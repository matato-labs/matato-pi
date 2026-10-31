import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { pathToFileURL } from 'node:url';
import { beforeEach, expect, it, vi } from 'vitest';

import {
  remoteChannels,
  type RemoteInput,
  type RemoteManagerBridge,
  type RemoteState,
} from '../src/desktop/remoteContract.js';
import { RemoteManager } from '../src/desktop/remoteManager.js';

type InvokeHandler = (
  event: IpcMainInvokeEvent,
  input?: RemoteInput | string | number,
) => Promise<RemoteState>;

const electron = vi.hoisted(() => ({
  handlers: new Map<string, InvokeHandler>(),
  listeners: new Map<string, (event: IpcMainEvent) => void>(),
  windows: [] as Array<{
    webContents: { mainFrame: { url: string } };
    loadFile: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    restore: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: InvokeHandler) => electron.handlers.set(channel, handler),
    on: (channel: string, listener: (event: IpcMainEvent) => void) =>
      electron.listeners.set(channel, listener),
  },
  BrowserWindow: class {
    webContents = {
      mainFrame: { url: '' },
      session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    };
    loadFile = vi.fn(async (file: string) => {
      this.webContents.mainFrame.url = pathToFileURL(file).href;
    });
    focus = vi.fn();
    restore = vi.fn();
    show = vi.fn();
    isDestroyed = () => false;
    isMinimized = () => true;
    on = vi.fn();

    constructor() {
      electron.windows.push(this);
    }
  },
}));

const document = '/fixture/remote settings/index.html';
const state: RemoteState = {
  version: 1,
  activeId: 'local',
  remotes: [],
  loadedId: null,
  pendingId: null,
  localRunning: false,
  error: null,
};

function setup() {
  const bridge = {
    state: vi.fn(async () => state),
    save: vi.fn(async (_input: RemoteInput) => state),
    remove: vi.fn(async (_id: string) => state),
    connect: vi.fn(async (_id: string) => state),
  } satisfies RemoteManagerBridge;
  const workspace = { mainFrame: { url: 'https://office.example/' } };
  const manager = new RemoteManager(
    document,
    '/fixture/remotePreload.cjs',
    bridge,
    () => workspace as Electron.WebContents,
  );

  return { bridge, manager, workspace };
}

function window() {
  const result = electron.windows[0];
  if (!result) throw new Error('Manager window was not created.');
  return result;
}

function event(sender = window().webContents, senderFrame = sender.mainFrame): IpcMainInvokeEvent {
  return { sender, senderFrame } as IpcMainInvokeEvent;
}

async function invoke(
  channel: string,
  sender: IpcMainInvokeEvent,
  input?: RemoteInput | string | number,
) {
  const handler = electron.handlers.get(channel);
  if (!handler) throw new Error(`Missing IPC handler: ${channel}`);
  return handler(sender, input);
}

function openFrom(sender: IpcMainInvokeEvent) {
  const listener = electron.listeners.get(remoteChannels.open);
  if (!listener) throw new Error('Missing workspace open listener.');
  listener(sender as IpcMainEvent);
}

beforeEach(() => {
  electron.handlers.clear();
  electron.listeners.clear();
  electron.windows.length = 0;
});

it('routes all valid calls only from the manager main frame and exact file URL', async () => {
  const { bridge, manager } = setup();
  await manager.open();
  const input = { name: 'Office', origin: 'https://office.example' };

  expect(window().webContents.mainFrame.url).toBe(pathToFileURL(document).href);
  await expect(invoke(remoteChannels.state, event())).resolves.toEqual(state);
  await expect(invoke(remoteChannels.save, event(), input)).resolves.toEqual(state);
  await expect(invoke(remoteChannels.remove, event(), 'office')).resolves.toEqual(state);
  await expect(invoke(remoteChannels.connect, event(), 'local')).resolves.toEqual(state);

  expect(bridge.state).toHaveBeenCalledExactlyOnceWith();
  expect(bridge.save).toHaveBeenCalledExactlyOnceWith(input);
  expect(bridge.remove).toHaveBeenCalledExactlyOnceWith('office');
  expect(bridge.connect).toHaveBeenCalledExactlyOnceWith('local');
});

it.each(['foreign window', 'iframe', 'wrong document', 'query', 'fragment'])(
  'denies every privileged channel from a %s',
  async (source) => {
    const { bridge, manager } = setup();
    await manager.open();
    const contents = window().webContents;
    let sender = event();
    if (source === 'foreign window') {
      sender = event({ mainFrame: { url: pathToFileURL(document).href } });
    }
    if (source === 'iframe') sender = event(contents, { url: pathToFileURL(document).href });
    if (source === 'wrong document') contents.mainFrame.url = 'https://attacker.example/';
    if (source === 'query') contents.mainFrame.url += '?untrusted=1';
    if (source === 'fragment') contents.mainFrame.url += '#untrusted';

    for (const channel of [
      remoteChannels.state,
      remoteChannels.save,
      remoteChannels.remove,
      remoteChannels.connect,
    ]) {
      await expect(invoke(channel, sender, 'office')).rejects.toThrow('access denied');
    }
    expect(bridge.state).not.toHaveBeenCalled();
    expect(bridge.save).not.toHaveBeenCalled();
    expect(bridge.remove).not.toHaveBeenCalled();
    expect(bridge.connect).not.toHaveBeenCalled();
  },
);

it('denies IPC before a manager window exists even with a matching file URL', async () => {
  const { bridge } = setup();
  const sender = event({ mainFrame: { url: pathToFileURL(document).href } });

  await expect(invoke(remoteChannels.state, sender)).rejects.toThrow('access denied');
  expect(bridge.state).not.toHaveBeenCalled();
});

it.each([remoteChannels.connect, remoteChannels.remove])(
  'rejects non-string IDs on %s before forwarding to the bridge',
  async (channel) => {
    const { bridge, manager } = setup();
    await manager.open();

    await expect(invoke(channel, event(), 42)).rejects.toThrow('Invalid connection ID');
    expect(bridge.connect).not.toHaveBeenCalled();
    expect(bridge.remove).not.toHaveBeenCalled();
  },
);

it('allows only the current workspace main frame to open the manager', async () => {
  const { workspace } = setup();

  openFrom(event({ mainFrame: { url: workspace.mainFrame.url } }));
  openFrom(event(workspace, { url: workspace.mainFrame.url }));
  expect(electron.windows).toHaveLength(0);

  openFrom(event(workspace));
  expect(electron.windows).toHaveLength(1);
  expect(window().loadFile).toHaveBeenCalledExactlyOnceWith(document);

  openFrom(event(workspace));
  expect(electron.windows).toHaveLength(1);
  expect(window().restore).toHaveBeenCalledOnce();
  expect(window().show).toHaveBeenCalledOnce();
  expect(window().focus).toHaveBeenCalledOnce();
});
