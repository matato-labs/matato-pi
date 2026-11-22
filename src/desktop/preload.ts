import { contextBridge, ipcRenderer } from 'electron';

import { desktopChannels, type DesktopBridge, type RemoteInput } from '../shared/desktop.ts';

const desktop: DesktopBridge = Object.freeze({
  platform: process.platform,
  sandboxed: process.sandboxed,
  contextIsolated: process.contextIsolated,
  notifyBotCompleted: () => ipcRenderer.invoke(desktopChannels.botCompleted),
  workspaces: Object.freeze({
    state: () => ipcRenderer.invoke(desktopChannels.state),
    connect: (id: string) => ipcRenderer.invoke(desktopChannels.connect, id),
  }),
  connections: Object.freeze({
    list: () => ipcRenderer.invoke(desktopChannels.list),
    save: (input: RemoteInput) => ipcRenderer.invoke(desktopChannels.save, input),
    remove: (id: string) => ipcRenderer.invoke(desktopChannels.remove, id),
  }),
});

contextBridge.exposeInMainWorld('desktop', desktop);
