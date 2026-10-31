import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createApplication } from '../src/server/bootstrap.js';

const desktop = vi.hoisted(() => ({
  handlers: new Map<string, (event: { preventDefault(): void }) => void>(),
  close: vi.fn(async () => {}),
  start: vi.fn(async () => ({ url: 'http://127.0.0.1:4000' })),
  loadURL: vi.fn(async () => {}),
  openManager: vi.fn(async () => {}),
  quit: vi.fn(),
  exit: vi.fn(),
  showErrorBox: vi.fn(),
}));

vi.mock('../src/server/bootstrap.js', () => ({
  createApplication: vi.fn(() => ({ start: desktop.start, close: desktop.close })),
}));
vi.mock('../src/desktop/remoteConnections.js', () => ({
  RemoteConnections: class {
    value = { version: 1, activeId: 'local', remotes: [] };
    load = vi.fn(async () => this.value);
    select = vi.fn(async () => this.value);
  },
}));
vi.mock('../src/desktop/workspaceWindow.js', () => ({
  WorkspaceWindow: class {
    stop = vi.fn();
    load = desktop.loadURL;
  },
}));
vi.mock('../src/desktop/remoteManager.js', () => ({
  RemoteManager: class {
    open = desktop.openManager;
  },
}));
vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => true,
    on: (name: string, listener: (event: { preventDefault(): void }) => void) =>
      desktop.handlers.set(name, listener),
    whenReady: async () => {},
    getPath: () => '/fixture/userData',
    quit: desktop.quit,
    exit: desktop.exit,
  },
  BrowserWindow: class {
    static getAllWindows = () => [];
    webContents = {
      session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    };
    once = vi.fn();
    loadURL = desktop.loadURL;
  },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: { showErrorBox: desktop.showErrorBox },
}));

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  desktop.handlers.clear();
  desktop.close.mockResolvedValue();
  desktop.start.mockResolvedValue({ url: 'http://127.0.0.1:4000' });
  desktop.loadURL.mockResolvedValue();
  desktop.openManager.mockResolvedValue();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function quitRequest() {
  const event = { preventDefault: vi.fn() };

  desktop.handlers.get('before-quit')!(event);

  expect(event.preventDefault).toHaveBeenCalledOnce();
}

async function launch() {
  await import('../src/desktop/main.js');

  await expect.poll(() => desktop.loadURL.mock.calls.length).toBe(1);
}

it('desktop starts its backend on port 4000 by default', async () => {
  await launch();

  expect(createApplication).toHaveBeenCalledExactlyOnceWith({ port: 4000 });
});

it('desktop preserves an explicit PORT override', async () => {
  vi.stubEnv('PORT', '4123');
  await launch();

  expect(createApplication).toHaveBeenCalledExactlyOnceWith({ port: 4123 });
});

it('desktop reports failed cleanup without quitting, then permits an explicit retry', async () => {
  await launch();
  desktop.close.mockRejectedValueOnce(new Error('Sensitive fixture failure'));
  quitRequest();

  await expect.poll(() => desktop.showErrorBox.mock.calls.length).toBe(1);
  expect(desktop.quit).not.toHaveBeenCalled();
  expect(desktop.exit).not.toHaveBeenCalled();
  expect(desktop.showErrorBox.mock.calls[0]?.join(' ')).toContain('Choose Quit again');
  expect(desktop.showErrorBox.mock.calls[0]?.join(' ')).not.toContain('Sensitive');

  quitRequest();

  await expect.poll(() => desktop.quit.mock.calls.length).toBe(1);
  expect(desktop.close).toHaveBeenCalledTimes(2);

  const final = { preventDefault: vi.fn() };

  desktop.handlers.get('before-quit')!(final);

  expect(final.preventDefault).not.toHaveBeenCalled();
});

it('repeated desktop quit requests cannot bypass pending cleanup', async () => {
  await launch();

  let resolve = () => {};

  desktop.close.mockReturnValueOnce(
    new Promise<void>((done) => {
      resolve = done;
    }),
  );
  quitRequest();
  quitRequest();

  expect(desktop.close).toHaveBeenCalledOnce();
  expect(desktop.quit).not.toHaveBeenCalled();

  resolve();

  await expect.poll(() => desktop.quit.mock.calls.length).toBe(1);
});

it('desktop owns pending startup before there is a backend and never opens a window after quit', async () => {
  let ready = () => {};

  desktop.start.mockReturnValueOnce(
    new Promise((resolve) => {
      ready = () => resolve({ url: 'http://127.0.0.1:4000' });
    }),
  );

  let stopped = () => {};

  desktop.close.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      stopped = resolve;
    }),
  );
  await import('../src/desktop/main.js');

  await expect.poll(() => desktop.start.mock.calls.length).toBe(1);

  quitRequest();

  expect(desktop.close).toHaveBeenCalledOnce();
  expect(desktop.quit).not.toHaveBeenCalled();

  ready();
  await Promise.resolve();

  expect(desktop.loadURL).not.toHaveBeenCalled();

  stopped();

  await expect.poll(() => desktop.quit.mock.calls.length).toBe(1);
});

it('failed startup cleanup remains owned and can be retried without a returned backend', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  desktop.start.mockRejectedValueOnce(new Error('Fixture startup cleanup failed'));
  desktop.close.mockRejectedValueOnce(new Error('Initial cleanup failed'));
  await import('../src/desktop/main.js');

  await expect.poll(() => desktop.openManager.mock.calls.length).toBe(1);
  expect(desktop.quit).not.toHaveBeenCalled();
  expect(desktop.close).toHaveBeenCalledOnce();

  desktop.close.mockRejectedValueOnce(new Error('Fixture cleanup still failed'));
  quitRequest();

  await expect.poll(() => desktop.showErrorBox.mock.calls.length).toBe(1);
  expect(desktop.quit).not.toHaveBeenCalled();

  quitRequest();

  await expect.poll(() => desktop.quit.mock.calls.length).toBe(1);
});

it('page load failure opens recovery without quitting or stopping owned work', async () => {
  desktop.loadURL.mockRejectedValueOnce(new Error('Fixture window failure'));
  await launch();

  await expect.poll(() => desktop.openManager.mock.calls.length).toBe(1);
  expect(desktop.quit).not.toHaveBeenCalled();
  expect(desktop.close).not.toHaveBeenCalled();
  expect(desktop.exit).not.toHaveBeenCalled();

  desktop.close.mockRejectedValueOnce(new Error('Fixture stop failure'));
  quitRequest();

  await expect.poll(() => desktop.showErrorBox.mock.calls.length).toBe(1);
  expect(desktop.quit).not.toHaveBeenCalled();

  quitRequest();

  await expect.poll(() => desktop.quit.mock.calls.length).toBe(1);
  expect(desktop.close).toHaveBeenCalledTimes(2);
});
