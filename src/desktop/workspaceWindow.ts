import { BrowserWindow, dialog, session, shell } from 'electron';

import { userBrowserPartition } from '../shared/userBrowser.ts';
import { installUserBrowser } from './userBrowser.ts';

export class WorkspaceWindow {
  private window?: BrowserWindow;
  private origin = '';
  private label = '';

  constructor(
    private readonly preload: string,
    private readonly failed: () => void,
    private readonly recover: () => void,
  ) {}

  get contents() {
    return this.window?.webContents;
  }

  get targetOrigin() {
    return this.origin;
  }

  focus() {
    if (!this.window || this.window.isDestroyed()) return false;
    if (this.window.isMinimized()) this.window.restore();
    this.window.show();
    this.window.focus();

    return true;
  }

  async load(origin: string, label: string, current: () => boolean, path = '/') {
    this.origin = new URL(origin).origin;
    this.label = label;
    const window = this.getWindow();

    window.hide();
    window.setTitle(`Matato Pi · Connecting: ${label}`);
    let responseCode = 0;
    const navigated = (_event: Electron.Event, _url: string, code: number) => {
      if (current()) responseCode = code;
    };
    window.webContents.on('did-navigate', navigated);
    const loading = window.loadURL(`${this.origin}${path}`);
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        loading,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            if (current()) window.webContents.stop();
            reject(new Error('Connection timed out.'));
          }, 20_000);
        }),
      ]);
      if (!current()) return;
      if (responseCode >= 400) throw new Error('The server returned an HTTP error.');
      window.setTitle(`Matato Pi · ${label}`);
      this.focus();
    } finally {
      clearTimeout(timer);
      window.webContents.removeListener('did-navigate', navigated);
    }
  }

  setLabel(label: string) {
    this.label = label;
    if (this.window && !this.window.isDestroyed()) this.window.setTitle(`Matato Pi · ${label}`);
  }

  stop() {
    this.window?.webContents.stop();
  }

  private getWindow() {
    if (this.window && !this.window.isDestroyed()) return this.window;

    const window = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 780,
      minHeight: 560,
      backgroundColor: '#282421',
      show: false,
      webPreferences: {
        preload: this.preload,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: true,
        allowRunningInsecureContent: false,
      },
    });

    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    window.webContents.session.setPermissionCheckHandler(() => false);
    installUserBrowser(
      window.webContents,
      session.fromPartition(userBrowserPartition),
      () => this.origin,
    );
    window.webContents.on('page-title-updated', (event) => {
      event.preventDefault();
      window.setTitle(`Matato Pi · ${this.label}`);
    });
    window.webContents.on('will-navigate', (event, destination) => {
      if (new URL(destination).origin === this.origin) return;
      event.preventDefault();
      void this.openExternal(destination);
    });
    window.webContents.on('will-redirect', (event, destination) => {
      if (new URL(destination).origin !== this.origin) event.preventDefault();
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      void this.openExternal(url);

      return { action: 'deny' };
    });
    window.webContents.on('before-input-event', (event, input) => {
      if (
        input.type !== 'keyDown' ||
        input.isAutoRepeat ||
        input.key.toLowerCase() !== 'l' ||
        !input.shift ||
        input.alt ||
        input.control === input.meta
      )
        return;

      event.preventDefault();
      this.recover();
    });
    window.webContents.on('render-process-gone', () => this.failed());
    window.on('closed', () => {
      this.window = undefined;
    });
    this.window = window;

    return window;
  }

  private async openExternal(value: string) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
      const result = await dialog.showMessageBox({
        type: 'question',
        message: 'Open this link in your browser?',
        detail: url.origin,
        buttons: ['Cancel', 'Open link'],
        defaultId: 0,
        cancelId: 0,
      });
      if (result.response === 1) await shell.openExternal(url.href);
    } catch {
      // Invalid or unavailable external links do not change the workspace.
    }
  }
}
