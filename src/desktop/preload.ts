import { contextBridge } from 'electron';

export interface DesktopInfo {
  readonly platform: NodeJS.Platform;
  readonly sandboxed: boolean;
  readonly contextIsolated: boolean;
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
});

contextBridge.exposeInMainWorld('desktop', desktop);
