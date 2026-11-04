import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { WorkspaceWindow } from '../src/desktop/workspaceWindow.js';

type NavigationEvent = { preventDefault(): void };
type Listener = (event: NavigationEvent, url: string, code: number) => void;

const desktop = vi.hoisted(() => ({
  listeners: new Map<string, Listener>(),
  loadURL: vi.fn(async (_url: string) => {}),
  stop: vi.fn(),
  hide: vi.fn(),
  show: vi.fn(),
  title: vi.fn(),
  external: vi.fn(async (_url: string) => {}),
  confirm: vi.fn(async () => ({ response: 0 })),
}));

vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = {
      session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
      on: (name: string, listener: Listener) => desktop.listeners.set(name, listener),
      removeListener: (name: string, listener: Listener) => {
        if (desktop.listeners.get(name) === listener) desktop.listeners.delete(name);
      },
      setWindowOpenHandler: vi.fn(),
      stop: desktop.stop,
    };
    on = vi.fn();
    hide = desktop.hide;
    show = desktop.show;
    focus = vi.fn();
    isDestroyed = () => false;
    isMinimized = () => false;
    setTitle = desktop.title;
    loadURL = desktop.loadURL;
  },
  shell: { openExternal: desktop.external },
  dialog: { showMessageBox: desktop.confirm },
}));

beforeEach(() => {
  vi.clearAllMocks();
  desktop.listeners.clear();
  desktop.loadURL.mockImplementation(async (url) => {
    desktop.listeners.get('did-navigate')?.({ preventDefault() {} }, url, 200);
  });
  desktop.confirm.mockResolvedValue({ response: 0 });
});

afterEach(() => vi.useRealTimers());

it('rejects HTTP error pages and does not show a falsely connected workspace', async () => {
  desktop.loadURL.mockImplementationOnce(async (url) => {
    desktop.listeners.get('did-navigate')?.({ preventDefault() {} }, url, 502);
  });
  const workspace = new WorkspaceWindow('/preload.cjs', vi.fn());

  await expect(workspace.load('https://office.example', 'Office', () => true)).rejects.toThrow(
    'HTTP error',
  );
  expect(desktop.hide).toHaveBeenCalledOnce();
  expect(desktop.show).not.toHaveBeenCalled();
  expect(desktop.listeners.has('did-navigate')).toBe(false);
});

it('bounds failed loads and stops navigation before recovery', async () => {
  vi.useFakeTimers();
  desktop.loadURL.mockReturnValueOnce(new Promise<void>(() => {}));
  const workspace = new WorkspaceWindow('/preload.cjs', vi.fn());
  const loading = expect(
    workspace.load('https://office.example', 'Office', () => true),
  ).rejects.toThrow('timed out');
  await vi.advanceTimersByTimeAsync(20_000);
  await loading;

  expect(desktop.stop).toHaveBeenCalledOnce();
  expect(desktop.show).not.toHaveBeenCalled();
});

it('blocks cross-origin redirects and requires approval for external navigation', async () => {
  const workspace = new WorkspaceWindow('/preload.cjs', vi.fn());
  await workspace.load('https://office.example', 'Office', () => true);
  const redirect = { preventDefault: vi.fn() };
  desktop.listeners.get('will-redirect')!(redirect, 'https://attacker.example', 302);
  expect(redirect.preventDefault).toHaveBeenCalledOnce();
  const external = { preventDefault: vi.fn() };
  desktop.listeners.get('will-navigate')!(external, 'https://elsewhere.example', 200);
  await Promise.resolve();
  expect(external.preventDefault).toHaveBeenCalledOnce();
  expect(desktop.confirm).toHaveBeenCalledOnce();
  expect(desktop.external).not.toHaveBeenCalled();
});

it('preserves same-origin navigation and the target title after page-title changes', async () => {
  const workspace = new WorkspaceWindow('/preload.cjs', vi.fn());
  await workspace.load('https://office.example', 'Office', () => true);
  const navigation = { preventDefault: vi.fn() };
  desktop.listeners.get('will-navigate')!(navigation, 'https://office.example/settings', 200);
  expect(navigation.preventDefault).not.toHaveBeenCalled();
  workspace.setLabel('Renamed');
  const title = { preventDefault: vi.fn() };
  desktop.listeners.get('page-title-updated')!(title, 'Wrong machine', 200);
  expect(title.preventDefault).toHaveBeenCalledOnce();
  expect(desktop.title).toHaveBeenLastCalledWith('Matato Pi · Renamed');
});
