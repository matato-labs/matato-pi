import type { MenuItemConstructorOptions } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';

import type {
  RemoteInput,
  RemoteManagerBridge,
  RemotePreferences,
} from '../src/desktop/remoteContract.js';

const desktop = vi.hoisted(() => ({
  preferences: {
    version: 1,
    activeId: 'office',
    remotes: [{ id: 'office', name: 'Office', origin: 'https://office.example' }],
  } as RemotePreferences,
  bridge: null as RemoteManagerBridge | null,
  menu: [] as Array<MenuItemConstructorOptions>,
  loadRegistry: vi.fn(async () => {}),
  select: vi.fn(async (_id: string) => {}),
  save: vi.fn(async (_input: RemoteInput) => {}),
  remove: vi.fn(async (_id: string) => {}),
  start: vi.fn(async () => ({ url: 'http://127.0.0.1:4000' })),
  close: vi.fn(async () => {}),
  load: vi.fn(async (_origin: string, _name: string, current: () => boolean) => {
    if (current()) desktop.visibleOrigin = _origin;
  }),
  visibleOrigin: '',
  stop: vi.fn(),
  open: vi.fn(async () => {}),
  confirm: vi.fn(async () => ({ response: 1 })),
  showError: vi.fn(),
  quit: vi.fn(),
}));

vi.mock('../src/server/bootstrap.js', () => ({
  createApplication: vi.fn(() => ({ start: desktop.start, close: desktop.close })),
}));
vi.mock('../src/desktop/remoteConnections.js', () => ({
  RemoteConnections: class {
    get value() {
      return structuredClone(desktop.preferences);
    }
    load = desktop.loadRegistry;
    save = desktop.save;
    remove = desktop.remove;
    async select(id: string) {
      await desktop.select(id);
      desktop.preferences.activeId = id;
    }
  },
}));
vi.mock('../src/desktop/workspaceWindow.js', () => ({
  WorkspaceWindow: class {
    stop = desktop.stop;
    load = desktop.load;
    focus = vi.fn(() => true);
  },
}));
vi.mock('../src/desktop/remoteManager.js', () => ({
  RemoteManager: class {
    constructor(_document: string, _preload: string, bridge: RemoteManagerBridge) {
      desktop.bridge = bridge;
    }
    open = desktop.open;
  },
}));
vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => true,
    getPath: () => '/fixture/userData',
    whenReady: async () => {},
    on: vi.fn(),
    quit: desktop.quit,
  },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {
    buildFromTemplate: (menu: Array<MenuItemConstructorOptions>) => {
      desktop.menu = menu;
      return menu;
    },
    setApplicationMenu: vi.fn(),
  },
  dialog: { showMessageBox: desktop.confirm, showErrorBox: desktop.showError },
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  desktop.preferences = {
    version: 1,
    activeId: 'office',
    remotes: [{ id: 'office', name: 'Office', origin: 'https://office.example' }],
  };
  desktop.bridge = null;
  desktop.visibleOrigin = '';
  desktop.menu = [];
  desktop.start.mockResolvedValue({ url: 'http://127.0.0.1:4000' });
  desktop.loadRegistry.mockResolvedValue();
  desktop.confirm.mockResolvedValue({ response: 1 });
  desktop.load.mockImplementation(async (origin, _name, current) => {
    if (current()) desktop.visibleOrigin = origin;
  });
});

function bridge() {
  if (!desktop.bridge) throw new Error('Manager bridge was not installed.');
  return desktop.bridge;
}

async function launch() {
  await import('../src/desktop/main.js');
  await expect.poll(() => desktop.preferences.activeId).toBe('office');
  await expect.poll(() => desktop.select.mock.calls.length).toBe(1);
}

function menuItem(label: string) {
  const submenu = desktop.menu.find((item) => item.label === 'Remote')?.submenu;
  if (!Array.isArray(submenu)) throw new Error('Missing Remote menu.');
  const item = submenu.find((entry) => entry.label === label);
  if (!item) throw new Error(`Missing menu item: ${label}`);
  return item;
}

function clickMenu(label: string) {
  const click = menuItem(label).click;
  if (!click) throw new Error(`Menu item has no action: ${label}`);
  // Electron supplies these arguments, but the target-switch callbacks do not use them.
  Reflect.apply(click, undefined, []);
}

it('boots a remote-only workspace without creating a Local application', async () => {
  await launch();
  const { createApplication } = await import('../src/server/bootstrap.js');

  expect(createApplication).not.toHaveBeenCalled();
  expect(desktop.load).toHaveBeenCalledWith(
    'https://office.example',
    'Office',
    expect.any(Function),
  );
  expect(await bridge().state()).toMatchObject({
    loadedId: 'office',
    pendingId: null,
    localRunning: false,
    error: null,
  });
  expect(menuItem('Office').checked).toBe(true);
  expect(menuItem('Local').checked).toBe(false);
});

it('starts Local lazily through the native menu and reuses it after remote switching', async () => {
  await launch();
  clickMenu('Local');
  await expect.poll(() => desktop.preferences.activeId).toBe('local');
  expect(desktop.start).toHaveBeenCalledOnce();
  expect(await bridge().state()).toMatchObject({ loadedId: 'local', localRunning: true });

  await bridge().connect('office');

  expect(desktop.close).not.toHaveBeenCalled();
  expect(await bridge().state()).toMatchObject({ loadedId: 'office', localRunning: true });
  expect(desktop.confirm).toHaveBeenCalledWith(
    expect.objectContaining({ detail: expect.stringContaining('Work continues') }),
  );
  await bridge().connect('local');
  const { createApplication } = await import('../src/server/bootstrap.js');

  expect(createApplication).toHaveBeenCalledOnce();
  expect(desktop.start).toHaveBeenCalledOnce();
  expect(desktop.close).not.toHaveBeenCalled();
  expect(desktop.visibleOrigin).toBe('http://127.0.0.1:4000');
});

it('retries Local after failed startup only after its previous owner is cleaned up', async () => {
  await launch();
  desktop.start.mockRejectedValueOnce(new Error('Port conflict'));
  await bridge().connect('local');
  expect(desktop.close).toHaveBeenCalledOnce();
  expect(await bridge().state()).toMatchObject({ loadedId: 'office', localRunning: false });

  await bridge().connect('local');
  const { createApplication } = await import('../src/server/bootstrap.js');
  expect(createApplication).toHaveBeenCalledTimes(2);
  expect(desktop.start).toHaveBeenCalledTimes(2);
  expect(await bridge().state()).toMatchObject({ loadedId: 'local', error: null });
});

it('does not let a stale Local startup replace a newer remote selection', async () => {
  await launch();
  let finish = () => {};
  desktop.start.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ url: 'http://127.0.0.1:4000' });
    }),
  );
  const local = bridge().connect('local');
  await expect.poll(() => desktop.start.mock.calls.length).toBe(1);
  expect(await bridge().state()).toMatchObject({ pendingId: 'local' });

  await bridge().connect('office');
  finish();
  await local;

  expect(desktop.load.mock.calls.map(([origin]) => origin)).toEqual([
    'https://office.example',
    'https://office.example',
  ]);
  expect(desktop.visibleOrigin).toBe('https://office.example');
  expect(desktop.preferences.activeId).toBe('office');
  expect(await bridge().state()).toMatchObject({ loadedId: 'office', pendingId: null });
  expect(desktop.close).not.toHaveBeenCalled();
});

it('opens the manager on remote boot failure without silently starting Local', async () => {
  desktop.load.mockRejectedValueOnce(new Error('Certificate failure with sensitive detail'));
  await import('../src/desktop/main.js');
  await expect.poll(() => desktop.open.mock.calls.length).toBe(1);
  const { createApplication } = await import('../src/server/bootstrap.js');

  expect(createApplication).not.toHaveBeenCalled();
  expect(desktop.select).not.toHaveBeenCalled();
  expect(desktop.quit).not.toHaveBeenCalled();
  expect(await bridge().state()).toMatchObject({
    activeId: 'office',
    loadedId: null,
    pendingId: null,
    localRunning: false,
    error: expect.stringContaining('Could not connect'),
  });
  expect((await bridge().state()).error).not.toContain('sensitive');

  clickMenu('Retry selected connection');
  await expect.poll(() => desktop.select.mock.calls.length).toBe(1);
  expect(await bridge().state()).toMatchObject({ loadedId: 'office', error: null });
});

it('keeps the current workspace and work running when switching is cancelled', async () => {
  await launch();
  desktop.confirm.mockResolvedValueOnce({ response: 0 });

  await bridge().connect('local');

  expect(desktop.start).not.toHaveBeenCalled();
  expect(desktop.stop).toHaveBeenCalledOnce();
  expect(desktop.load).toHaveBeenCalledOnce();
  expect(desktop.close).not.toHaveBeenCalled();
  expect(await bridge().state()).toMatchObject({ loadedId: 'office', pendingId: null });
});

it('opens recovery for an unreadable registry without rewriting or starting Local', async () => {
  desktop.loadRegistry.mockRejectedValueOnce(new Error('Malformed registry'));
  await import('../src/desktop/main.js');
  await expect.poll(() => desktop.open.mock.calls.length).toBe(1);

  expect(desktop.start).not.toHaveBeenCalled();
  expect(desktop.load).not.toHaveBeenCalled();
  expect(menuItem('Local').enabled).toBe(false);
  await expect(bridge().save({ name: 'New', origin: 'https://new.example' })).rejects.toThrow(
    'The saved connection file is invalid or unreadable',
  );
  await bridge().connect('local');
  expect(desktop.save).not.toHaveBeenCalled();
  expect(desktop.start).not.toHaveBeenCalled();
});
