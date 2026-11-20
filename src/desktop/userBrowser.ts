import { isIP } from 'node:net';

import type { Session, WebContents } from 'electron';

import { userBrowserPartition } from '../shared/userBrowser.ts';

function allowedHostname(host: string) {
  return host.includes('.') && !host.endsWith('.localhost') && !isIP(host);
}

function allowed(value: string, workspaceOrigin: string) {
  if (value === 'about:blank') return true;
  const url = URL.parse(value);
  if (!url || !['https:', 'http:', 'wss:', 'ws:'].includes(url.protocol)) return false;

  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return (
    !url.username &&
    !url.password &&
    allowedHostname(host) &&
    host !== URL.parse(workspaceOrigin)?.hostname.toLowerCase().replace(/\.$/, '')
  );
}

/** Keep user browsing outside the workspace session and renderer privileges. */
export function installUserBrowser(host: WebContents, browser: Session, origin: () => string) {
  browser.setPermissionCheckHandler(() => false);
  browser.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const denyDownload = (event: Electron.Event) => event.preventDefault();
  browser.on('will-download', denyDownload);
  host.once('destroyed', () => browser.off('will-download', denyDownload));
  browser.webRequest.onBeforeRequest(({ url }, callback) =>
    callback({ cancel: !allowed(url, origin()) }),
  );

  host.on('will-attach-webview', (event, preferences, params) => {
    if (
      params.partition !== userBrowserPartition ||
      !allowed(params.src || 'about:blank', origin())
    ) {
      event.preventDefault();
      return;
    }

    delete preferences.preload;
    Object.assign(preferences, {
      session: browser,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      experimentalFeatures: false,
      enableBlinkFeatures: '',
    });
  });

  host.on('did-attach-webview', (_event, guest) => {
    guest.setWindowOpenHandler(() => ({ action: 'deny' }));
    guest.on('will-frame-navigate', (event) => {
      if (!allowed(event.url, origin())) event.preventDefault();
    });
    guest.on('will-redirect', (event) => {
      if (!allowed(event.url, origin())) event.preventDefault();
    });
  });
}
