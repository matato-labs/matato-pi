import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { dialog, net, shell } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';

import { registerWorkspaceIpc } from '../../src/desktop/workspaceIpc.ts';
import { WorkspaceWindow } from '../../src/desktop/workspaceWindow.ts';
import { startLocalServer } from '../../src/desktop/localServer.ts';

const loadUrl = vi.fn<(url: string) => Promise<void>>(async () => {});

let userData: string;
vi.mock('../../src/desktop/localServer.ts', () => ({ startLocalServer: vi.fn() }));

vi.mock('../../src/desktop/workspaceIpc.ts', () => ({ registerWorkspaceIpc: vi.fn() }));

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => true,
    on() {},
    getPath: () => userData,
    async whenReady() {},
  },
  Menu: { setApplicationMenu() {} },
  net: { fetch: globalThis.fetch },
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
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
      },
      setWindowOpenHandler: vi.fn(),
      getURL: () => loadUrl.mock.lastCall?.[0] ?? '',
      isCrashed: () => false,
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

it('recovers in offline setup and connects to local and saved HTTPS servers without Docker', async (ctx) => {
  userData = mkdtempSync(join(tmpdir(), 'matato-desktop-'));
  ctx.onTestFinished(() => rmSync(userData, { recursive: true, force: true }));
  const remotes = [{ id: 'office', name: 'Office', origin: 'https://office.example' }];
  writeFileSync(
    join(userData, 'remoteConnections.json'),
    JSON.stringify({ version: 1, activeId: 'local', remotes }),
  );
  const broken = join(userData, 'mountFolders.json');
  writeFileSync(broken, '{malformed');
  let protocol = 2;
  const server = createServer((request, response) => {
    response.writeHead(request.url === '/api/ready' ? 200 : 404, {
      'Content-Type': 'application/json',
    });
    response.end(JSON.stringify({ product: 'matato-pi', protocol, ready: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  ctx.onTestFinished(() => {
    server.closeAllConnections();
    server.close();
    vi.unstubAllEnvs();
  });
  const port = (server.address() as AddressInfo).port;
  vi.stubEnv('PORT', String(port));
  await import('../../src/desktop/main.ts');
  const registration = vi.mocked(registerWorkspaceIpc);
  await vi.waitFor(() => expect(loadUrl.mock.lastCall?.[0]).toMatch(/^file:.*setup\/index.html$/));
  const [workspace, bridge, , setup] = registration.mock.lastCall!;
  expect(await setup.state()).toMatchObject({
    error: expect.stringMatching(/compatible/),
    folders: null,
    remotes,
  });
  expect(workspace.targetOrigin).toBe('');
  await expect(setup.start()).rejects.toThrow(/port is in use/);

  await setup.save({ ...remotes[0], name: 'Lab' });
  expect(readFileSync(broken, 'utf8')).toBe('{malformed');
  protocol = 1;
  expect(await bridge.connect('local')).toMatchObject({
    loadedId: 'local',
    pendingId: null,
    local: true,
  });
  expect(loadUrl).toHaveBeenLastCalledWith(`http://127.0.0.1:${port}/`);
  const saved = () => JSON.parse(readFileSync(join(userData, 'connections.json'), 'utf8'));
  expect(saved()).toEqual({
    activeId: 'local',
    remotes: [{ id: 'office', name: 'Lab', origin: 'https://office.example' }],
  });

  const transport = vi
    .spyOn(net, 'fetch')
    .mockImplementation(async (url) =>
      url === 'https://office.example/api/ready'
        ? Response.json({ product: 'matato-pi', protocol: 1, ready: true })
        : new Response(null, { status: 404 }),
    );
  ctx.onTestFinished(() => transport.mockRestore());
  expect(await bridge.connect('office')).toMatchObject({ loadedId: 'office', local: false });
  expect(loadUrl).toHaveBeenLastCalledWith('https://office.example/');
  expect(saved().activeId).toBe('office');
  expect(startLocalServer).not.toHaveBeenCalled();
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
