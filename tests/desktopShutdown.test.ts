import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createApplication } from '../src/server/bootstrap.js';

const desktop = vi.hoisted(() => ({
  handlers: new Map<string, (event: { preventDefault(): void }) => void>(),
  close: vi.fn(async () => {}),
  start: vi.fn(async () => ({ url: 'http://127.0.0.1:3000' })),
  loadURL: vi.fn(async () => {}),
  quit: vi.fn(),
  exit: vi.fn(),
  showErrorBox: vi.fn(),
}));

vi.mock('../src/server/bootstrap.js', () => ({
  createApplication: vi.fn(() => ({ start: desktop.start, close: desktop.close })),
}));
vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => true,
    on: (name: string, listener: (event: { preventDefault(): void }) => void) =>
      desktop.handlers.set(name, listener),
    whenReady: async () => {},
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
  desktop.start.mockResolvedValue({ url: 'http://127.0.0.1:3000' });
  desktop.loadURL.mockResolvedValue();
});

afterEach(() => vi.restoreAllMocks());

function quitRequest() {
  const event = { preventDefault: vi.fn() };

  desktop.handlers.get('before-quit')!(event);

  expect(event.preventDefault).toHaveBeenCalledOnce();
}

async function launch() {
  await import('../src/desktop/main.js');

  await expect.poll(() => desktop.loadURL.mock.calls.length).toBe(1);
}

it('desktop starts its backend only on port 3000', async () => {
  await launch();

  expect(createApplication).toHaveBeenCalledExactlyOnceWith({ port: 3000 });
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
      ready = () => resolve({ url: 'http://127.0.0.1:3000' });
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
  await import('../src/desktop/main.js');

  await expect.poll(() => desktop.showErrorBox.mock.calls.length).toBe(1);
  expect(desktop.quit).not.toHaveBeenCalled();

  desktop.close.mockRejectedValueOnce(new Error('Fixture cleanup still failed'));
  quitRequest();

  await expect.poll(() => desktop.showErrorBox.mock.calls.length).toBe(2);
  expect(desktop.quit).not.toHaveBeenCalled();

  quitRequest();

  await expect.poll(() => desktop.quit.mock.calls.length).toBe(1);
});

it('window startup failure uses guarded cleanup rather than exiting the owned backend', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  desktop.loadURL.mockRejectedValueOnce(new Error('Fixture window failure'));
  await launch();

  await expect.poll(() => desktop.quit.mock.calls.length).toBe(1);
  expect(desktop.exit).not.toHaveBeenCalled();

  desktop.close.mockRejectedValueOnce(new Error('Fixture stop failure'));
  desktop.quit.mockClear();
  quitRequest();

  await expect.poll(() => desktop.showErrorBox.mock.calls.length).toBe(2);
  expect(desktop.quit).not.toHaveBeenCalled();
});
