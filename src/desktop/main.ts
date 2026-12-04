import { app, BrowserWindow, Menu, dialog } from 'electron';

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type {
  RemoteConnection,
  SetupBridge,
  SetupState,
  WorkspaceState,
} from '../shared/desktop.ts';

import { startLocalServer } from './localServer.ts';
import { DesktopPreferences } from './preferences.ts';
import { probeServer } from './probe.ts';
import { registerWorkspaceIpc } from './workspaceIpc.ts';
import { WorkspaceWindow } from './workspaceWindow.ts';

const directory = dirname(fileURLToPath(import.meta.url));
const setupUrl = pathToFileURL(join(directory, 'setup', 'index.html')).href;
const port = Number(process.env.PORT ?? 4000);
let localOrigin: string;
let preferences: DesktopPreferences;
let workspace: WorkspaceWindow;
let loadedId: string | null = null;
let pendingId: string | null = null;
let remoteSetup = false;
let error: string | null = null;
let registryError: string | null = null;
let busy = false;
let generation = 0;
let quitting = false;

function state(): WorkspaceState {
  return {
    targets: [
      { id: 'local', name: 'Local' },
      ...preferences.connections.value.remotes.map(({ id, name }) => ({ id, name })),
    ],
    loadedId,
    pendingId,
    local: workspace.targetOrigin === localOrigin,
    error: registryError ?? error,
  };
}

function setupState(): SetupState {
  const folders = preferences.availableFolders();
  const { remotes } = preferences.connections.value;
  return {
    folders,
    localOrigin,
    error: registryError ?? error,
    remotes,
    remote: remoteSetup,
    canImport:
      !!folders &&
      !registryError &&
      !remotes.length &&
      existsSync(join(folders.data, 'matato-pi.sqlite3')),
  };
}

async function recover(message: string | null, remote = false) {
  remoteSetup = remote;
  generation++;
  pendingId = loadedId = null;
  error = message;
  if (!quitting) await workspace.showSetup(setupUrl);
}

function unavailable(status: 'offline' | 'incompatible', remote?: string) {
  if (remote)
    return `Could not connect to ${remote}. Check the private HTTPS address, certificate, and server version.`;
  if (status === 'offline') return 'No server is listening on this computer.';
  return 'The local port did not return a compatible, ready Matato Pi server. Wait for startup or check the port.';
}

async function openTarget(
  id: string,
  remote: RemoteConnection | undefined,
  current: () => boolean,
) {
  const origin = remote?.origin ?? localOrigin;
  const status = await probeServer(origin);
  if (!current()) return;
  if (status !== 'ready') {
    await recover(unavailable(status, remote?.name), !!remote);
    return;
  }
  await workspace.load(origin, remote?.name ?? 'Local', current);
  if (!current()) return;
  loadedId = id;
  if (!registryError) await preferences.connections.select(id);
}

function savedRemote(id: string) {
  if (id === 'local') return;
  const remote = preferences.connections.value.remotes.find((entry) => entry.id === id);
  if (!remote) throw new Error('Connection not found.');
  return remote;
}

async function connect(id: string): Promise<WorkspaceState> {
  if (quitting || busy || pendingId) return state();
  const attempt = ++generation;
  const current = () => generation === attempt && !quitting;
  const remote = savedRemote(id);
  pendingId = id;
  error = null;
  try {
    await openTarget(id, remote, current);
  } catch {
    if (current())
      await recover('Could not open the workspace. Check the server and retry.', !!remote);
  } finally {
    if (current()) pendingId = null;
  }
  return state();
}

async function change<T>(operation: () => Promise<T>) {
  if (quitting || pendingId || busy) throw new Error('Wait for the current operation to finish.');
  if (registryError) throw new Error(registryError);
  busy = true;
  try {
    return await operation();
  } finally {
    busy = false;
  }
}

function setupBridge(): SetupBridge {
  return {
    state: async () => setupState(),
    save: (input) => change(() => preferences.connections.save(input, 'local')),
    remove: (id) => change(() => preferences.connections.remove(id, 'local')),
    choose: (folder) =>
      change(async () => {
        const result = await dialog.showOpenDialog({
          title:
            folder === 'pi'
              ? 'Choose the Pi profile folder (parent of agent)'
              : 'Choose the Matato data folder',
          defaultPath: preferences.folders[folder],
          properties: ['openDirectory', 'createDirectory'],
        });
        if (!result.canceled && result.filePaths.length === 1)
          preferences.folders = { ...preferences.folders, [folder]: result.filePaths[0] };
        return setupState();
      }),
    importLegacy: () =>
      change(async () => {
        try {
          await preferences.importLegacy();
        } catch {
          throw new Error(
            'Could not import connections from this data folder. The legacy database was not changed.',
          );
        }
        return setupState();
      }),
    start: async () => {
      await change(async () => {
        const status = await probeServer(localOrigin);
        if (status === 'ready') return;
        if (status !== 'offline')
          throw new Error(
            'The local port is in use or the server is still starting. Check the port, then retry.',
          );
        const compose = app.isPackaged
          ? join(process.resourcesPath, 'compose.yaml')
          : join(app.getAppPath(), 'compose.yaml');
        const image =
          process.env.MATATO_SERVER_IMAGE ?? `ghcr.io/matato-labs/matato-pi:v${app.getVersion()}`;
        await startLocalServer(preferences.folders, {
          compose,
          origin: localOrigin,
          image,
          userData: app.getPath('userData'),
          install: app.isPackaged ? dirname(process.resourcesPath) : app.getAppPath(),
        });
      });
      const result = await connect('local');
      if (result.loadedId !== 'local')
        throw new Error(result.error ?? 'The local server is not ready. Retry the connection.');
    },
  };
}

async function startDesktop() {
  Menu.setApplicationMenu(null);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('PORT must be a valid TCP port.');
  localOrigin = new URL(`http://127.0.0.1:${port}`).origin;
  preferences = new DesktopPreferences(app.getPath('userData'));
  try {
    await preferences.connections.load();
  } catch {
    registryError =
      'Could not read the desktop connection file. Restore it and restart Desktop. Your saved connections were not changed.';
  }
  workspace = new WorkspaceWindow(
    join(directory, 'preload.cjs'),
    () => void recover('The workspace stopped. Retry the connection.'),
    () => void recover(null),
  );
  registerWorkspaceIpc(
    workspace,
    { state: async () => state(), connect, openSetup: () => recover(null, true) },
    setupUrl,
    setupBridge(),
  );
  await connect(preferences.connections.value.activeId);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => workspace?.focus());
  app.on('before-quit', () => {
    quitting = true;
    generation++;
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (!quitting && workspace && BrowserWindow.getAllWindows().length === 0)
      void connect(preferences.connections.value.activeId);
  });
  void app
    .whenReady()
    .then(startDesktop)
    .catch((cause: Error) => {
      if (!quitting) dialog.showErrorBox('Matato Pi could not start', cause.message);
    });
}
