import { EventEmitter } from 'node:events';

import { dialog, shell } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';

import { registerWorkspaceIpc } from '../../src/desktop/workspaceIpc.ts';
import { WorkspaceWindow } from '../../src/desktop/workspaceWindow.ts';
import { RemoteConnections } from '../../src/domain/desktopConnections/index.ts';
import type { RemotePreferences } from '../../src/shared/desktop.ts';

const loadUrl = vi.fn<(url: string) => Promise<void>>(async () => {});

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
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })), showErrorBox() {} },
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
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
      },
      getURL: () => loadUrl.mock.lastCall?.[0] ?? '',
      setWindowOpenHandler: vi.fn(),
      stop() {},
    });

    loadURL = loadUrl;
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

beforeEach(() => vi.clearAllMocks());

it('opens HTTP and HTTPS links directly in the browser and rejects non-web links', async () => {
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
  expect(open({ ...link, url: 'http://guide.example/help' })).toEqual({ action: 'deny' });
  expect(open({ ...link, url: 'file:///tmp/setup.html' })).toEqual({ action: 'deny' });

  expect(vi.mocked(shell.openExternal).mock.calls).toEqual([
    ['https://guide.example/setup?mode=desktop#start'],
    ['http://guide.example/help'],
  ]);
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  expect(workspace.targetOrigin).toBe('https://office.example');
});

it('requires microphone consent from the active workspace and rejects camera and frame requests', async () => {
  const workspace = new WorkspaceWindow(
    '',
    () => {},
    () => {},
  );
  await workspace.load('https://office.example', 'Office', () => true);
  const sender = workspace.contents!;
  const request = vi.mocked(sender.session.setPermissionRequestHandler).mock.lastCall![0]!;
  const check = vi.mocked(sender.session.setPermissionCheckHandler).mock.lastCall![0]!;
  const details = { isMainFrame: true, requestingUrl: 'https://office.example/chat' };
  const origin = workspace.targetOrigin;
  const reply = vi.fn();
  const prompt = vi.mocked(dialog.showMessageBox);

  request(sender, 'media', reply, { ...details, isMainFrame: false, mediaTypes: ['audio'] });
  request(sender, 'media', reply, { ...details, mediaTypes: ['audio', 'video'] });
  request(sender, 'media', reply, {
    ...details,
    requestingUrl: 'https://other.example',
    mediaTypes: ['audio'],
  });
  expect(reply.mock.calls).toEqual([[false], [false], [false]]);
  expect(prompt).not.toHaveBeenCalled();
  expect(check(sender, 'media', origin, { ...details, mediaType: 'audio' })).toBe(false);

  prompt.mockResolvedValueOnce({ response: 1, checkboxChecked: false });
  request(sender, 'media', reply, { ...details, mediaTypes: ['audio'] });
  await vi.waitFor(() => expect(reply).toHaveBeenLastCalledWith(true));
  expect(check(sender, 'media', origin, { ...details, mediaType: 'audio' })).toBe(true);
  expect(check(sender, 'media', origin, { ...details, mediaType: 'video' })).toBe(false);
  await workspace.load('https://other.example', 'Other', () => true);
  expect(check(sender, 'media', origin, { ...details, mediaType: 'audio' })).toBe(false);
  const other = { ...details, requestingUrl: 'https://other.example/chat' };
  expect(check(sender, 'media', workspace.targetOrigin, { ...other, mediaType: 'audio' })).toBe(
    false,
  );
  request(sender, 'media', reply, { ...other, mediaTypes: ['audio'] });
  await vi.waitFor(() => expect(reply).toHaveBeenLastCalledWith(false));
});

it('recovers to Local after a failed switch and saves the selection after a direct retry', async () => {
  await import('../../src/desktop/main.ts');
  const registration = vi.mocked(registerWorkspaceIpc);
  await vi.waitFor(() => expect(registration).toHaveBeenCalled());
  const [, targetOrigin, , bridge] = registration.mock.lastCall!;
  await vi.waitFor(async () => {
    expect(await bridge.workspaces.state()).toMatchObject({ loadedId: 'local', pendingId: null });
  });

  loadUrl.mockRejectedValueOnce(new Error('Office is unavailable.'));
  const failed = await bridge.workspaces.connect('office');

  expect(failed).toMatchObject({ loadedId: 'local', pendingId: null, local: true });
  expect(failed.error).toMatch(/could not connect.+local remains available/i);
  expect(loadUrl).toHaveBeenLastCalledWith('http://127.0.0.1:4000/settings?section=connections');
  expect(preferences.activeId).toBe('local');

  const result = await bridge.workspaces.connect('office');

  expect(result).toMatchObject({ loadedId: 'office', pendingId: null, local: false, error: null });
  expect(targetOrigin()).toBe('https://office.example');
  expect(preferences.activeId).toBe('office');
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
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
