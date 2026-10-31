import { contextBridge, ipcRenderer } from 'electron';

import { remoteChannels } from './remoteContract.js';

export interface DesktopInfo {
  readonly platform: NodeJS.Platform;
  readonly sandboxed: boolean;
  readonly contextIsolated: boolean;
  readonly openRemote: () => void;
}

declare global {
  interface Window {
    readonly desktop?: DesktopInfo;
  }
}

const desktop: DesktopInfo = Object.freeze({
  platform: process.platform,
  sandboxed: process.sandboxed,
  contextIsolated: process.contextIsolated,
  openRemote: () => ipcRenderer.send(remoteChannels.open),
});

contextBridge.exposeInMainWorld('desktop', desktop);
