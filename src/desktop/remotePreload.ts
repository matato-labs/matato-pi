import { contextBridge, ipcRenderer } from 'electron';

import {
  remoteChannels,
  type RemoteInput,
  type RemoteManagerBridge,
  type RemoteState,
} from './remoteContract.js';

const bridge: RemoteManagerBridge = Object.freeze({
  state: (): Promise<RemoteState> => ipcRenderer.invoke(remoteChannels.state),
  save: (input: RemoteInput): Promise<RemoteState> =>
    ipcRenderer.invoke(remoteChannels.save, input),
  remove: (id: string): Promise<RemoteState> => ipcRenderer.invoke(remoteChannels.remove, id),
  connect: (id: string): Promise<RemoteState> => ipcRenderer.invoke(remoteChannels.connect, id),
});

contextBridge.exposeInMainWorld('remoteManager', bridge);

declare global {
  interface Window {
    readonly remoteManager?: RemoteManagerBridge;
  }
}
