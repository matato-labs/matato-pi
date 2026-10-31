import { app, BrowserWindow, Menu, dialog, type MenuItemConstructorOptions } from 'electron';

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApplication } from '../server/bootstrap.js';

import { RemoteConnections } from './remoteConnections.js';
import type { RemoteManagerBridge, RemotePreferences, RemoteState } from './remoteContract.js';
import { RemoteManager } from './remoteManager.js';
import { WorkspaceWindow } from './workspaceWindow.js';

const directory = dirname(fileURLToPath(import.meta.url));
let application: ReturnType<typeof createApplication> | undefined;
let backend: Awaited<ReturnType<ReturnType<typeof createApplication>['start']>> | undefined;
let localStarting: ReturnType<ReturnType<typeof createApplication>['start']> | undefined;
let connections: RemoteConnections;
let manager: RemoteManager;
let workspace: WorkspaceWindow;
let loadedId: string | null = null;
let pendingId: string | null = null;
let error: string | null = null;
let registryError: string | null = null;
let changingConnections = false;
let generation = 0;
let quitting = false;
let closing = false;
let shutdownRequested = false;

function state(): RemoteState {
  return {
    ...connections.value,
    loadedId,
    pendingId,
    localRunning: Boolean(backend),
    error: registryError ?? error,
  };
}

function ensureWritable() {
  if (shutdownRequested) throw new Error('Pi Bot is shutting down.');
  if (registryError) throw new Error(registryError);
}

function canConnect() {
  return !shutdownRequested && !registryError && !changingConnections;
}

function refreshMenu() {
  const targets = [
    { id: 'local', name: 'Local' },
    ...connections.value.remotes.map(({ id, name }) => ({ id, name })),
  ];
  const targetItems: Array<MenuItemConstructorOptions> = targets.map((target) => ({
    label: target.name,
    type: 'radio',
    checked: loadedId === target.id,
    enabled: canConnect(),
    click: () => void connect(target.id),
  }));

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
      {
        label: 'Remote',
        submenu: [
          ...targetItems,
          { type: 'separator' },
          { label: 'Manage connections…', click: () => void openManager() },
          {
            label: 'Retry selected connection',
            enabled: canConnect(),
            click: () => void connect(connections.value.activeId),
          },
        ],
      },
      { label: 'File', submenu: [{ role: 'quit' }] },
    ]),
  );
}

async function openManager() {
  if (shutdownRequested) return;
  try {
    await manager.open();
  } catch {
    dialog.showErrorBox('Remote settings unavailable', 'Restart Pi Bot to reopen Remote settings.');
  }
}

async function confirmSwitch(id: string) {
  if (!loadedId || id === loadedId) return true;
  const result = await dialog.showMessageBox({
    type: 'question',
    message: 'Switch execution target?',
    detail:
      'Work continues on the previous server. Unsaved forms may be lost. Message drafts stay with their server.',
    buttons: ['Cancel', 'Switch'],
    defaultId: 0,
    cancelId: 0,
  });

  return result.response === 1;
}

async function startLocal() {
  if (application) {
    await application.close();
    application = undefined;
  }
  if (shutdownRequested) throw new Error('Pi Bot is shutting down.');
  const owner = (application = createApplication({ port: Number(process.env.PORT ?? 4000) }));
  try {
    return await owner.start();
  } catch {
    await owner.close();
    if (application === owner) {
      application = undefined;
    }
    throw new Error('Local startup failed. Retry after resolving the local server conflict.');
  }
}

async function targetUrl(id: string) {
  if (id !== 'local') {
    const remote = connections.value.remotes.find((entry) => entry.id === id);
    if (!remote) throw new Error('Connection not found.');

    return { origin: remote.origin, name: remote.name };
  }

  backend = await (localStarting ??= startLocal().catch((error: Error) => {
    localStarting = undefined;
    throw error;
  }));

  return { origin: backend.url, name: 'Local' };
}

function isCurrent(attempt: number) {
  return attempt === generation && !shutdownRequested;
}

async function loadTarget(id: string, attempt: number) {
  const target = await targetUrl(id);
  const current = () => isCurrent(attempt);
  if (!current()) return;
  loadedId = null;
  refreshMenu();
  await workspace.load(target.origin, target.name, current);
  if (!current()) return;
  loadedId = id;
  await connections.select(id);
}

async function connect(id: string): Promise<RemoteState> {
  if (!canConnect()) return state();
  if (!(await confirmSwitch(id)) || !canConnect()) return state();
  const attempt = ++generation;
  pendingId = id;
  error = null;
  workspace.stop();

  try {
    await loadTarget(id, attempt);
  } catch {
    if (!isCurrent(attempt)) return state();
    error =
      'Could not connect. Check the server, Tailscale, and certificate, then retry or choose Local.';
    await openManager();
  } finally {
    if (attempt === generation) {
      pendingId = null;
      refreshMenu();
    }
  }

  return state();
}

async function changeConnections(change: () => Promise<RemotePreferences>): Promise<RemoteState> {
  ensureWritable();
  if (pendingId || changingConnections)
    throw new Error('Wait for the current operation to finish.');
  changingConnections = true;
  refreshMenu();
  try {
    await change();
    const active = connections.value.remotes.find((remote) => remote.id === loadedId);
    if (active) workspace.setLabel(active.name);

    return state();
  } finally {
    changingConnections = false;
    refreshMenu();
  }
}

function managerBridge(): RemoteManagerBridge {
  return {
    state: async () => state(),
    save: (input) => changeConnections(() => connections.save(input, loadedId)),
    remove: (id) =>
      changeConnections(() => {
        if (loadedId === id) throw new Error('Switch away before deleting this connection.');

        return connections.remove(id);
      }),
    connect,
  };
}

async function startDesktop() {
  connections = new RemoteConnections(join(app.getPath('userData'), 'remoteConnections.json'));
  try {
    await connections.load();
  } catch {
    registryError =
      'The saved connection file is invalid or unreadable. Restore remoteConnections.json in your desktop userData directory, then restart Pi Bot. The file was not changed.';
  }
  workspace = new WorkspaceWindow(join(directory, 'preload.cjs'), () => {
    loadedId = null;
    error = 'The workspace stopped. Retry the connection or choose another target.';
    refreshMenu();
    void openManager();
  });
  manager = new RemoteManager(
    join(directory, 'remote', 'index.html'),
    join(directory, 'remotePreload.cjs'),
    managerBridge(),
    () => workspace.contents,
  );
  refreshMenu();
  if (shutdownRequested) return;
  if (registryError) await openManager();
  else await connect(connections.value.activeId);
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
        'Pi Bot has not quit: a worker may still be running. Choose Quit again to retry cleanup. Do not restart or reuse the data directory until cleanup succeeds.',
      );
    },
  );
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (shutdownRequested || !workspace) return;
    if (pendingId || !loadedId || !workspace.focus()) void openManager();
  });
  app.on('before-quit', requestQuit);
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (shutdownRequested || !workspace) return;
    if (BrowserWindow.getAllWindows().length === 0) void openManager();
  });
  void app
    .whenReady()
    .then(startDesktop)
    .catch(() => {
      if (shutdownRequested) return;
      dialog.showErrorBox(
        'Pi Bot could not start',
        'Startup failed. Choose Quit to clean up before restarting.',
      );
    });
}
