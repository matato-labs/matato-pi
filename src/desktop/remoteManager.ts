import { BrowserWindow, dialog, ipcMain } from 'electron';

import { pathToFileURL } from 'node:url';

import { remoteChannels, type RemoteInput, type RemoteManagerBridge } from './remoteContract.js';

export class RemoteManager {
  private window?: BrowserWindow;

  constructor(
    private readonly document: string,
    private readonly preload: string,
    bridge: RemoteManagerBridge,
    workspace: () => Electron.WebContents | undefined,
  ) {
    const trusted = (event: Electron.IpcMainInvokeEvent) => {
      const contents = this.window?.webContents;
      if (
        !contents ||
        event.sender !== contents ||
        event.senderFrame !== contents.mainFrame ||
        event.senderFrame.url !== pathToFileURL(this.document).href
      ) {
        throw new Error('Desktop connection access denied.');
      }
    };

    ipcMain.handle(remoteChannels.state, (event) => {
      trusted(event);

      return bridge.state();
    });
    ipcMain.handle(remoteChannels.save, (event, input: RemoteInput) => {
      trusted(event);

      return bridge.save(input);
    });
    ipcMain.handle(remoteChannels.remove, (event, id: string) => {
      trusted(event);
      if (typeof id !== 'string') throw new Error('Invalid connection ID.');

      return bridge.remove(id);
    });
    ipcMain.handle(remoteChannels.connect, (event, id: string) => {
      trusted(event);
      if (typeof id !== 'string') throw new Error('Invalid connection ID.');

      return bridge.connect(id);
    });
    ipcMain.on(remoteChannels.open, (event) => {
      const contents = workspace();
      if (event.sender !== contents || event.senderFrame !== contents?.mainFrame) return;
      void this.open().catch(() => {
        dialog.showErrorBox(
          'Remote settings unavailable',
          'Restart Pi Bot to reopen Remote settings.',
        );
      });
    });
  }

  async open() {
    if (this.window && !this.window.isDestroyed()) {
      if (this.window.isMinimized()) this.window.restore();
      this.window.show();
      this.window.focus();

      return;
    }

    const window = new BrowserWindow({
      width: 820,
      height: 760,
      minWidth: 480,
      minHeight: 500,
      title: 'Remote · Pi Bot',
      backgroundColor: '#282421',
      webPreferences: {
        preload: this.preload,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });

    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    window.webContents.session.setPermissionCheckHandler(() => false);
    window.webContents.on('will-attach-webview', (event) => event.preventDefault());
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.on('will-redirect', (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.on('closed', () => {
      this.window = undefined;
    });
    this.window = window;
    await window.loadFile(this.document);
  }
}
