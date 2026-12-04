import { ipcMain, Notification } from 'electron';

import { completionNotice } from '../shared/completionNotice.ts';
import {
  desktopChannels,
  type DesktopBridge,
  type RemoteInput,
  type SetupBridge,
} from '../shared/desktop.ts';

interface CurrentWindow {
  readonly contents: Electron.WebContents | undefined;
  readonly targetOrigin: string;
}

function sourceUrl(current: CurrentWindow, event: Electron.IpcMainInvokeEvent) {
  const contents = current.contents;
  if (
    !contents ||
    event.sender !== contents ||
    !event.senderFrame ||
    event.senderFrame !== contents.mainFrame
  )
    return '';
  return event.senderFrame.url;
}

export function registerWorkspaceIpc(
  current: CurrentWindow,
  bridge: DesktopBridge['workspaces'],
  setupUrl: string,
  setup: SetupBridge,
) {
  const authorize = (event: Electron.IpcMainInvokeEvent, access: 'workspace' | 'setup') => {
    const url = sourceUrl(current, event);
    if (!current.targetOrigin && url === setupUrl) return;
    if (access === 'workspace' && URL.canParse(url) && new URL(url).origin === current.targetOrigin)
      return;
    throw new Error('Desktop connection access denied.');
  };
  const checkedId = (id: string) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id))
      throw new Error('Invalid connection ID.');
    return id;
  };

  ipcMain.handle(desktopChannels.botCompleted, (event) => {
    authorize(event, 'workspace');
    if (Notification.isSupported()) new Notification(completionNotice).show();
  });
  ipcMain.handle(desktopChannels.state, (event) => {
    authorize(event, 'workspace');
    return bridge.state();
  });
  ipcMain.handle(desktopChannels.connect, (event, id: string) => {
    authorize(event, 'workspace');
    return bridge.connect(checkedId(id));
  });
  ipcMain.handle(desktopChannels.openSetup, (event) => {
    authorize(event, 'workspace');
    return bridge.openSetup();
  });
  ipcMain.handle(desktopChannels.save, (event, input: RemoteInput) => {
    authorize(event, 'setup');
    return setup.save(input);
  });
  ipcMain.handle(desktopChannels.remove, (event, id: string) => {
    authorize(event, 'setup');
    return setup.remove(checkedId(id));
  });

  ipcMain.handle(desktopChannels.setupState, (event) => {
    authorize(event, 'setup');
    return setup.state();
  });
  ipcMain.handle(desktopChannels.choose, (event, folder: string) => {
    authorize(event, 'setup');
    if (folder !== 'data' && folder !== 'pi') throw new Error('Invalid folder selection.');
    return setup.choose(folder);
  });
  ipcMain.handle(desktopChannels.start, (event) => {
    authorize(event, 'setup');
    return setup.start();
  });
  ipcMain.handle(desktopChannels.importLegacy, (event) => {
    authorize(event, 'setup');
    return setup.importLegacy();
  });
}
