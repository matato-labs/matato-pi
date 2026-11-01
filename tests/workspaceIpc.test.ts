import type { IpcMainInvokeEvent } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';

import { desktopChannels, type RemoteInput } from '../src/shared/desktop.js';
import { registerWorkspaceIpc } from '../src/desktop/workspaceIpc.js';

type Handler = (
  event: IpcMainInvokeEvent,
  input?: RemoteInput | string | number,
) => Promise<object>;
const electron = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => electron.handlers.set(channel, handler),
  },
}));

beforeEach(() => electron.handlers.clear());

function setup(origin = 'http://127.0.0.1:4000') {
  const state = {
    targets: [
      { id: 'local', name: 'Local' },
      { id: 'office', name: 'Office' },
    ],
    loadedId: 'office',
    pendingId: null,
    local: false,
    error: null,
  };
  const preferences = {
    activeId: 'local',
    remotes: [{ id: 'office', name: 'Office', origin: 'https://private.example' }],
  };
  const bridge = {
    workspaces: { state: vi.fn(async () => state), connect: vi.fn(async (_id: string) => state) },
    connections: {
      list: vi.fn(async () => preferences),
      save: vi.fn(async (_input: RemoteInput) => preferences),
      remove: vi.fn(async (_id: string) => preferences),
    },
  };
  const contents = { mainFrame: { url: `${origin}/settings?section=connections` } };
  let expectedOrigin = origin;
  registerWorkspaceIpc(
    () => contents as Electron.WebContents,
    () => expectedOrigin,
    'http://127.0.0.1:4000',
    bridge,
  );
  return {
    bridge,
    contents,
    changeTarget: (value: string) => {
      expectedOrigin = value;
    },
  };
}

function event(sender: { mainFrame: { url: string } }, senderFrame = sender.mainFrame) {
  return { sender, senderFrame } as IpcMainInvokeEvent;
}

async function invoke(
  channel: string,
  sender: IpcMainInvokeEvent,
  input?: RemoteInput | string | number,
) {
  const handler = electron.handlers.get(channel);
  if (!handler) throw new Error('Missing IPC handler');
  return handler(sender, input);
}

it('allows connection CRUD only from the Local workspace main frame', async () => {
  const { bridge, contents } = setup();
  const input = { name: 'Office', origin: 'https://office.example' };
  await invoke(desktopChannels.list, event(contents));
  await invoke(desktopChannels.save, event(contents), input);
  await invoke(desktopChannels.remove, event(contents), 'office');
  expect(bridge.connections.list).toHaveBeenCalledOnce();
  expect(bridge.connections.save).toHaveBeenCalledExactlyOnceWith(input);
  expect(bridge.connections.remove).toHaveBeenCalledExactlyOnceWith('office');
});

it('allows a selected HTTPS page to switch but never read or change the Local registry', async () => {
  const { bridge, contents } = setup('https://office.example');
  const state = await invoke(desktopChannels.state, event(contents));
  expect(JSON.stringify(state)).not.toContain('origin');
  expect(JSON.stringify(state)).not.toContain('private.example');
  await invoke(desktopChannels.connect, event(contents), 'local');
  expect(bridge.workspaces.connect).toHaveBeenCalledExactlyOnceWith('local');
  for (const channel of [desktopChannels.list, desktopChannels.save, desktopChannels.remove]) {
    await expect(invoke(channel, event(contents), 'office')).rejects.toThrow('access denied');
  }
  expect(bridge.connections.list).not.toHaveBeenCalled();
  expect(bridge.connections.save).not.toHaveBeenCalled();
  expect(bridge.connections.remove).not.toHaveBeenCalled();
});

it.each(['foreign window', 'iframe', 'stale origin', 'opaque origin', 'lookalike origin'])(
  'denies all channels from %s',
  async (source) => {
    const { contents, changeTarget } = setup();
    let sender = event(contents);
    if (source === 'foreign window') sender = event({ mainFrame: { url: contents.mainFrame.url } });
    if (source === 'iframe') sender = event(contents, { url: contents.mainFrame.url });
    if (source === 'stale origin') changeTarget('https://office.example');
    if (source === 'opaque origin') contents.mainFrame.url = 'about:blank';
    if (source === 'lookalike origin')
      contents.mainFrame.url = 'http://127.0.0.1:4000.attacker.example';
    for (const channel of Object.values(desktopChannels))
      await expect(invoke(channel, sender, 'office')).rejects.toThrow('access denied');
  },
);

it.each([42, '../office', '', 'x'.repeat(129)])(
  'rejects invalid selector and delete IDs %#',
  async (id) => {
    const { bridge, contents } = setup();
    for (const channel of [desktopChannels.connect, desktopChannels.remove])
      await expect(invoke(channel, event(contents), id)).rejects.toThrow('Invalid connection ID');
    expect(bridge.workspaces.connect).not.toHaveBeenCalled();
    expect(bridge.connections.remove).not.toHaveBeenCalled();
  },
);
