import {
  app,
  BrowserWindow,
  Menu,
  dialog,
  safeStorage,
  type MenuItemConstructorOptions,
} from 'electron';

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { configureTailscale } from '../cli/tailscale.ts';
import { createApplication } from '../server/bootstrap.ts';
import type { RemoteConnections } from '../domain/desktopConnections/index.ts';
import type { DesktopBridge, RemotePreferences, WorkspaceState } from '../shared/desktop.ts';

import { SecretMigrationError } from '../storage/secretMigration.ts';

import { readLegacyDesktopKey } from './legacySecretKey.ts';
import { registerWorkspaceIpc } from './workspaceIpc.ts';
import { WorkspaceWindow } from './workspaceWindow.ts';

const directory = dirname(fileURLToPath(import.meta.url));
let application: ReturnType<typeof createApplication> | undefined;
let backend: Awaited<ReturnType<ReturnType<typeof createApplication>['start']>>;
let connections: RemoteConnections;
let workspace: WorkspaceWindow;
let loadedId: string | null = null;
let pendingId: string | null = null;
let error: string | null = null;
let registryError: string | null = null;
let changingConnections = false;
let confirming = false;
let generation = 0;
let quitting = false;
let closing = false;
let shutdownRequested = false;

function state(): WorkspaceState {
  return {
    targets: [
      { id: 'local', name: 'Local' },
      ...connections.value.remotes.map(({ id, name }) => ({ id, name })),
    ],
    loadedId,
    pendingId,
    local: workspace.targetOrigin === backend.url,
    error: registryError ?? error,
  };
}

function ensureWritable() {
  if (shutdownRequested) throw new Error('Matato Pi is shutting down.');
  if (registryError) throw new Error(registryError);
}

function canConnect() {
  return !shutdownRequested && !changingConnections && !confirming;
}

function refreshMenu() {
  const targetItems: Array<MenuItemConstructorOptions> = state().targets.map((target) => ({
    label: target.name,
    type: 'radio',
    checked: loadedId === target.id,
    enabled: canConnect() && (!registryError || target.id === 'local'),
    click: () => void connect(target.id),
  }));

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
      {
        label: 'Workspace',
        submenu: [
          ...targetItems,
          { type: 'separator' },
          { label: 'Local connection settings…', click: () => void connect('local', true) },
          {
            label: 'Retry selected connection',
            enabled: canConnect() && !registryError,
            click: () => void connect(connections.value.activeId),
          },
        ],
      },
      { label: 'File', submenu: [{ role: 'quit' }] },
    ]),
  );
}

async function confirmSwitch(id: string) {
  if (!canConnect()) return false;
  if (!loadedId || id === loadedId) return true;
  confirming = true;
  refreshMenu();
  try {
    const result = await dialog.showMessageBox({
      type: 'question',
      message: 'Switch workspace?',
      detail:
        'Work continues on the previous server. Unsaved forms may be lost. Message drafts stay with their server.',
      buttons: ['Cancel', 'Switch'],
      defaultId: 0,
      cancelId: 0,
    });
    return result.response === 1;
  } finally {
    confirming = false;
    refreshMenu();
  }
}

function isCurrent(attempt: number) {
  return attempt === generation && !shutdownRequested;
}

async function loadTarget(id: string, attempt: number, settings = false) {
  const remote = connections.value.remotes.find((entry) => entry.id === id);
  if (id !== 'local' && !remote) throw new Error('Connection not found.');
  if (registryError && id !== 'local') throw new Error(registryError);
  const current = () => isCurrent(attempt);
  if (!current()) return;
  loadedId = null;
  refreshMenu();
  await workspace.load(
    remote?.origin ?? backend.url,
    remote?.name ?? 'Local',
    current,
    settings ? '/settings?section=connections' : '/',
  );
  if (current()) loadedId = id;
}

async function recoverLocal(attempt: number) {
  try {
    await loadTarget('local', attempt, true);
  } catch {
    if (!isCurrent(attempt)) return;
    workspace.focus();
    dialog.showErrorBox(
      'Workspace unavailable',
      'Use the Workspace menu to retry Local or quit Matato Pi.',
    );
  }
}

async function connect(id: string, settings = false): Promise<WorkspaceState> {
  if (!(await confirmSwitch(id)) || !canConnect()) return state();
  const attempt = ++generation;
  pendingId = id;
  error = null;
  workspace.stop();

  try {
    await loadTarget(id, attempt, settings);
    if (isCurrent(attempt) && !registryError) await connections.select(id);
  } catch {
    if (!isCurrent(attempt)) return state();
    error =
      'Could not connect. Check the server, Tailscale, and certificate, then retry. Local remains available.';
    await recoverLocal(attempt);
  } finally {
    if (isCurrent(attempt)) {
      pendingId = null;
      refreshMenu();
    }
  }

  return state();
}

async function changeConnections(change: () => Promise<RemotePreferences>) {
  ensureWritable();
  if (pendingId || changingConnections || confirming)
    throw new Error('Wait for the current operation to finish.');
  changingConnections = true;
  refreshMenu();
  try {
    return await change();
  } finally {
    changingConnections = false;
    refreshMenu();
  }
}

function desktopBridge(): Pick<DesktopBridge, 'workspaces' | 'connections'> {
  return {
    workspaces: { state: async () => state(), connect },
    connections: {
      list: async () => {
        ensureWritable();
        return connections.value;
      },
      save: (input) => changeConnections(() => connections.save(input, loadedId)),
      remove: (id) => changeConnections(() => connections.remove(id, loadedId)),
    },
  };
}

async function startDesktop() {
  if (process.argv.includes('--tailscale')) configureTailscale();
  application = createApplication({
    port: Number(process.env.PORT ?? 4000),
    externalOrigin: process.env.MATATO_PI_EXTERNAL_ORIGIN,
    readLegacyDesktopKey: readLegacyDesktopKey(safeStorage),
  });
  backend = await application.start();
  if (shutdownRequested) return;
  connections = backend.services.desktopConnections;
  try {
    await connections.load();
  } catch {
    registryError =
      'Local connection records could not be read. Restore the Local database before editing connections.';
  }
  if (shutdownRequested) return;
  workspace = new WorkspaceWindow(join(directory, 'preload.cjs'), () => {
    if (shutdownRequested) return;
    const attempt = ++generation;
    pendingId = null;
    loadedId = null;
    error = 'The workspace stopped. Retry the connection from the Workspace menu.';
    void recoverLocal(attempt).finally(refreshMenu);
  });
  registerWorkspaceIpc(
    () => workspace.contents,
    () => workspace.targetOrigin,
    backend.url,
    desktopBridge(),
  );
  refreshMenu();
  await connect(registryError ? 'local' : connections.value.activeId);
}

function requestQuit(event: Electron.Event) {
  if (quitting) return;
  event.preventDefault();
  shutdownRequested = true;
  generation++;
  if (closing) return;
  closing = true;
  void (application?.close() ?? Promise.resolve()).then(
    () => {
      quitting = true;
      app.quit();
    },
    () => {
      closing = false;
      dialog.showErrorBox(
        'Shutdown not confirmed',
        'Matato Pi has not quit: a worker may still be running. Choose Quit again to retry cleanup. Do not restart or reuse the data directory until cleanup succeeds.',
      );
    },
  );
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (shutdownRequested || !workspace) return;
    if (!workspace.focus()) void connect('local');
  });
  app.on('before-quit', requestQuit);
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (shutdownRequested || !workspace) return;
    if (BrowserWindow.getAllWindows().length === 0) void connect('local');
  });
  void app
    .whenReady()
    .then(startDesktop)
    .catch((error: Error) => {
      if (shutdownRequested) return;
      dialog.showErrorBox(
        'Matato Pi could not start',
        application && !(error instanceof SecretMigrationError)
          ? 'Local startup failed. Choose Quit to clean up before restarting.'
          : error.message,
      );
    });
}
