import { app, BrowserWindow, Menu, shell, dialog } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../server/bootstrap.js';

const application = createApplication({ port: 3000 });
let backend: Awaited<ReturnType<typeof application.start>> | undefined;
let quitting = false;
let closing = false;
let shutdownRequested = false;
const directory = dirname(fileURLToPath(import.meta.url));

function openExternal(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') void shell.openExternal(url.href);
  } catch {
    /* Invalid links are not executable destinations. */
  }
}

async function openWindow() {
  if (!backend || shutdownRequested) return;
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 780,
    minHeight: 560,
    backgroundColor: '#f8f9fb',
    title: 'Pi Bot',
    show: false,
    webPreferences: {
      preload: join(directory, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  const origin = backend.url;
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.on('will-navigate', (event, destination) => {
    if (new URL(destination).origin === origin) return;
    event.preventDefault();
    openExternal(destination);
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  window.once('ready-to-show', () => window.show());
  await window.loadURL(origin);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) {
      void openWindow();
      return;
    }
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    shutdownRequested = true;
    if (closing) return;
    closing = true;
    void application.close().then(
      () => {
        quitting = true;
        app.quit();
      },
      () => {
        closing = false;
        dialog.showErrorBox(
          'Shutdown not confirmed',
          'Pi Bot has not quit: a worker may still be running. API access is closed. Do not restart or reuse the data directory; check its shutdown quarantine. Choose Quit again to retry cleanup. If it still fails, follow docs/desktopRunbook.md before restarting.',
        );
      },
    );
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void openWindow();
  });
  void app
    .whenReady()
    .then(async () => {
      if (shutdownRequested) return;
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
          { label: 'File', submenu: [{ role: 'quit' }] },
        ]),
      );
      backend = await application.start();
      await openWindow();
    })
    .catch(() => {
      if (shutdownRequested) return;
      console.error('Desktop startup failed; see docs/desktopRunbook.md.');
      dialog.showErrorBox(
        'Pi Bot could not start',
        'Startup failed. Choose Quit to retry any pending cleanup. If the data directory is quarantined, follow docs/desktopRunbook.md before restarting. No quarantine is cleared automatically.',
      );
      if (backend) app.quit();
    });
}
