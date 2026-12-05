import { contextBridge, ipcRenderer } from 'electron';

import {
  desktopChannels,
  type DesktopBridge,
  type MountFolders,
  type SetupBridge,
  type RemoteInput,
} from '../shared/desktop.ts';

const desktop: DesktopBridge = Object.freeze({
  platform: process.platform,
  sandboxed: process.sandboxed,
  contextIsolated: process.contextIsolated,
  notifyBotCompleted: () => ipcRenderer.invoke(desktopChannels.botCompleted),
  workspaces: Object.freeze({
    state: () => ipcRenderer.invoke(desktopChannels.state),
    openSetup: () => ipcRenderer.invoke(desktopChannels.openSetup),
    connect: (id: string) => ipcRenderer.invoke(desktopChannels.connect, id),
  }),
});

contextBridge.exposeInMainWorld('desktop', desktop);

if (location.protocol === 'file:' && process.isMainFrame) {
  const setup: SetupBridge = Object.freeze({
    state: () => ipcRenderer.invoke(desktopChannels.setupState),
    save: (input: RemoteInput) => ipcRenderer.invoke(desktopChannels.save, input),
    remove: (id: string) => ipcRenderer.invoke(desktopChannels.remove, id),
    choose: (folder: keyof MountFolders) => ipcRenderer.invoke(desktopChannels.choose, folder),
    start: () => ipcRenderer.invoke(desktopChannels.start),
    importLegacy: () => ipcRenderer.invoke(desktopChannels.importLegacy),
  });
  contextBridge.exposeInMainWorld('matatoSetup', setup);
}
