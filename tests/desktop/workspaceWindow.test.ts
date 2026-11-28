import { EventEmitter } from 'node:events';

import { shell } from 'electron';
import { expect, it, vi } from 'vitest';

import { registerWorkspaceIpc } from '../../src/desktop/workspaceIpc.ts';
import { WorkspaceWindow } from '../../src/desktop/workspaceWindow.ts';
import { RemoteConnections } from '../../src/domain/desktopConnections/index.ts';
import type { RemotePreferences } from '../../src/shared/desktop.ts';

const connections = new RemoteConnections({
  read: () => preferences,
  write: (value) => (preferences = value),
});

let preferences: RemotePreferences = {
  activeId: 'local',
  remotes: [{ id: 'office', name: 'Office', origin: 'https://office.example' }],
};

vi.mock('../../src/server/bootstrap.ts', () => ({
  createApplication: () => ({
    start: async () => ({
      url: 'http://127.0.0.1:4000',
      services: { desktopConnections: connections },
    }),
  }),
}));

vi.mock('../../src/desktop/workspaceIpc.ts', () => ({ registerWorkspaceIpc: vi.fn() }));

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => true,
    on() {},
    async whenReady() {},
  },
  Menu: { setApplicationMenu() {} },
  dialog: { showMessageBox: async () => ({ response: 0 }), showErrorBox() {} },
  shell: { openExternal: vi.fn(async () => {}) },
  session: {
    fromPartition: () =>
      Object.assign(new EventEmitter(), {
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        webRequest: { onBeforeRequest() {} },
      }),
  },
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      session: {
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
      },
      setWindowOpenHandler: vi.fn(),
      stop() {},
    });

    async loadURL() {}
    hide() {}
    show() {}
    focus() {}
    setTitle() {}
    isDestroyed() {
      return false;
    }
    isMinimized() {
      return false;
    }
  },
}));

it('opens web links directly in the browser and rejects non-web links', async () => {
  const workspace = new WorkspaceWindow(
    '',
    () => {},
    () => {},
  );
  await workspace.load('https://office.example', 'Office', () => true);
  const open = vi.mocked(workspace.contents!.setWindowOpenHandler).mock.lastCall![0];
  const link = {
    url: 'https://guide.example/setup?mode=desktop#start',
    frameName: '_blank',
    features: '',
    disposition: 'foreground-tab',
    referrer: { url: '', policy: 'no-referrer' },
  } as const;

  expect(open(link)).toEqual({ action: 'deny' });
  expect(open({ ...link, url: 'file:///tmp/setup.html' })).toEqual({ action: 'deny' });

  expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith(
    'https://guide.example/setup?mode=desktop#start',
  );
  expect(workspace.targetOrigin).toBe('https://office.example');
});

it('switches from the loaded workspace to the selected remote and saves the selection', async () => {
  await import('../../src/desktop/main.ts');
  const registration = vi.mocked(registerWorkspaceIpc);
  await vi.waitFor(() => expect(registration).toHaveBeenCalled());
  const [, targetOrigin, , bridge] = registration.mock.lastCall!;
  await vi.waitFor(async () => {
    expect(await bridge.workspaces.state()).toMatchObject({ loadedId: 'local', pendingId: null });
  });

  const result = await bridge.workspaces.connect('office');

  expect(result).toMatchObject({ loadedId: 'office', pendingId: null, local: false, error: null });
  expect(targetOrigin()).toBe('https://office.example');
  expect(preferences.activeId).toBe('office');
});

it('recovers without renderer support only for a fresh exact Ctrl/Cmd+Shift+L', async () => {
  let recovered = false;
  const workspace = new WorkspaceWindow(
    '',
    () => {},
    () => {
      recovered = true;
    },
  );
  await workspace.load('https://maintenance.example', 'Maintenance', () => true);
  const input: Electron.Input = {
    type: 'keyDown',
    key: 'L',
    code: 'KeyL',
    isAutoRepeat: false,
    isComposing: false,
    location: 0,
    modifiers: ['control', 'shift'],
    shift: true,
    control: true,
    meta: false,
    alt: false,
  };

  for (const change of [
    { isAutoRepeat: true },
    { type: 'keyUp' },
    { shift: false },
    { alt: true },
    { control: false },
    { meta: true },
    { key: 'K' },
  ]) {
    const event = { preventDefault: vi.fn() };
    workspace.contents!.emit('before-input-event', event, { ...input, ...change });
    expect(recovered).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
  }

  for (const modifiers of [
    { control: true, meta: false, key: 'L' },
    { control: false, meta: true, key: 'l' },
  ]) {
    recovered = false;
    let prevented = false;
    workspace.contents!.emit(
      'before-input-event',
      {
        preventDefault() {
          prevented = true;
        },
      },
      {
        ...input,
        ...modifiers,
      },
    );
    expect(recovered).toBe(true);
    expect(prevented).toBe(true);
  }
});
