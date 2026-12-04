import { EventEmitter } from 'node:events';

import { ipcMain } from 'electron';
import { expect, it, vi } from 'vitest';

import { registerWorkspaceIpc } from '../../src/desktop/workspaceIpc.ts';
import { desktopChannels, type SetupBridge } from '../../src/shared/desktop.ts';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  Notification: { isSupported: () => false },
}));

it('only the exact packaged main frame can start Docker, choose mounts, or edit saved servers', async () => {
  const setupUrl = 'file:///package/setup/index.html';
  const frame = { url: 'http://127.0.0.1:4000/' };
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame }) as Electron.WebContents;
  let origin = 'http://127.0.0.1:4000';
  const setup = { start: vi.fn(async () => {}) } as Partial<SetupBridge> as SetupBridge;
  registerWorkspaceIpc(
    {
      contents,
      get targetOrigin() {
        return origin;
      },
    },
    { openSetup: vi.fn(), state: vi.fn(), connect: vi.fn() },
    setupUrl,
    setup,
  );
  const handler = (name: string) =>
    vi.mocked(ipcMain.handle).mock.calls.find(([id]) => id === name)![1];
  const event = { sender: contents, senderFrame: frame } as Electron.IpcMainInvokeEvent;
  for (const channel of [
    desktopChannels.start,
    desktopChannels.choose,
    desktopChannels.save,
    desktopChannels.remove,
    desktopChannels.setupState,
    desktopChannels.importLegacy,
  ]) {
    expect(() => handler(channel)(event)).toThrow(/denied/);
  }
  origin = '';
  frame.url = 'file:///another/setup/index.html';
  expect(() => handler(desktopChannels.start)(event)).toThrow(/denied/);
  frame.url = setupUrl;
  expect(() =>
    handler(desktopChannels.start)({
      ...event,
      senderFrame: { ...frame },
    } as Electron.IpcMainInvokeEvent),
  ).toThrow(/denied/);
  expect(() => handler(desktopChannels.choose)(event, '/tmp/arbitrary-path')).toThrow(
    /invalid folder/i,
  );
  await handler(desktopChannels.start)(event);
  expect(setup.start).toHaveBeenCalledOnce();
});
