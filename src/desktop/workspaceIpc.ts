import { ipcMain, Notification } from 'electron';

import { completionNotice } from '../shared/completionNotice.ts';

import { desktopChannels, type DesktopBridge, type RemoteInput } from '../shared/desktop.ts';

export function registerWorkspaceIpc(
  contents: () => Electron.WebContents | undefined,
  targetOrigin: () => string,
  localOrigin: string,
  bridge: Pick<DesktopBridge, 'workspaces' | 'connections'>,
) {
  const trusted = (event: Electron.IpcMainInvokeEvent, localOnly = false) => {
    const current = contents();
    let origin = '';
    try {
      origin = new URL(event.senderFrame?.url ?? '').origin;
    } catch {
      // An invalid or detached frame is never trusted.
    }
    if (
      !current ||
      event.sender !== current ||
      event.senderFrame !== current.mainFrame ||
      origin !== targetOrigin() ||
      (localOnly && origin !== localOrigin)
    ) {
      throw new Error('Desktop connection access denied.');
    }
  };
  const checkedId = (id: string) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
      throw new Error('Invalid connection ID.');
    }
    return id;
  };

  ipcMain.handle(desktopChannels.botCompleted, (event) => {
    trusted(event);
    if (Notification.isSupported()) new Notification(completionNotice).show();
  });
  ipcMain.handle(desktopChannels.state, (event) => {
    trusted(event);
    return bridge.workspaces.state();
  });
  ipcMain.handle(desktopChannels.connect, (event, id: string) => {
    trusted(event);
    return bridge.workspaces.connect(checkedId(id));
  });
  ipcMain.handle(desktopChannels.list, (event) => {
    trusted(event, true);
    return bridge.connections.list();
  });
  ipcMain.handle(desktopChannels.save, (event, input: RemoteInput) => {
    trusted(event, true);
    return bridge.connections.save(input);
  });
  ipcMain.handle(desktopChannels.remove, (event, id: string) => {
    trusted(event, true);
    return bridge.connections.remove(checkedId(id));
  });
}
