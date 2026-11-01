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
  save: vi.fn(async (_input: RemoteInput, _loadedId?: string | null) => {}),
  remove: vi.fn(async (_id: string) => {}),
  start: vi.fn(async () => ({ url: 'http://127.0.0.1:4000' })),
  close: vi.fn(async () => {}),
  load: vi.fn(async (_origin: string, _name: string, current: () => boolean) => {
    if (current()) desktop.visibleOrigin = _origin;
  }),
  visibleOrigin: '',
  handlers: new Map<string, () => void>(),
  focus: vi.fn(() => true),
  setLabel: vi.fn(),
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
    focus = desktop.focus;
    setLabel = desktop.setLabel;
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
    on: (name: string, handler: () => void) => desktop.handlers.set(name, handler),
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
  desktop.handlers.clear();
  desktop.start.mockResolvedValue({ url: 'http://127.0.0.1:4000' });
  desktop.loadRegistry.mockResolvedValue();
  desktop.confirm.mockResolvedValue({ response: 1 });
  desktop.load.mockImplementation(async (origin, _name, current) => {
    if (current()) desktop.visibleOrigin = origin;
  });
});

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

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

it.each(['save', 'remove'] as const)(
  'blocks native switching during a connection %s',
  async (operation) => {
    await launch();
    await bridge().connect('local');
    const write = deferred();
    if (operation === 'save') {
      desktop.save.mockImplementationOnce(async (input) => {
        await write.promise;
        desktop.preferences.remotes[0] = { ...desktop.preferences.remotes[0]!, ...input };
      });
    } else {
      desktop.remove.mockImplementationOnce(async () => {
        await write.promise;
        desktop.preferences.remotes = [];
      });
    }
    const changing =
      operation === 'save'
        ? bridge().save({ id: 'office', name: 'Home', origin: 'https://home.example' })
        : bridge().remove('office');
    expect(menuItem('Office').enabled).toBe(false);
    expect(menuItem('Retry selected connection').enabled).toBe(false);
    clickMenu('Office');
    await bridge().connect('office');
    expect(desktop.load).toHaveBeenCalledTimes(2);
    await expect(bridge().save({ name: 'Other', origin: 'https://other.example' })).rejects.toThrow(
      'Wait',
    );
    write.resolve();
    await changing;
    expect(await bridge().state()).toMatchObject({
      loadedId: 'local',
      pendingId: null,
      error: null,
    });
    if (operation === 'save') {
      await bridge().connect('office');
      expect(desktop.visibleOrigin).toBe('https://home.example');
    } else {
      expect((await bridge().state()).remotes).toEqual([]);
    }
  },
);

it('rechecks connection mutations after switch confirmation', async () => {
  await launch();
  const confirmation = deferred();
  const write = deferred();
  desktop.confirm.mockImplementationOnce(async () => {
    await confirmation.promise;
    return { response: 1 };
  });
  const connecting = bridge().connect('local');
  desktop.save.mockImplementationOnce(() => write.promise);
  const saving = bridge().save({ id: 'office', name: 'Renamed', origin: 'https://office.example' });
  confirmation.resolve();
  await connecting;
  expect(desktop.start).not.toHaveBeenCalled();
  write.resolve();
  await saving;
});

it('unblocks switching after a connection save fails', async () => {
  await launch();
  desktop.save.mockRejectedValueOnce(new Error('Disk unavailable'));
  await expect(bridge().save({ name: 'Home', origin: 'https://home.example' })).rejects.toThrow(
    'Disk',
  );
  expect(menuItem('Local').enabled).toBe(true);
  await bridge().connect('local');
  expect(desktop.visibleOrigin).toBe('http://127.0.0.1:4000');
});

it('passes the loaded target to origin protection after selection persistence fails', async () => {
  await launch();
  await bridge().connect('local');
  desktop.select.mockRejectedValueOnce(new Error('Disk unavailable'));
  await bridge().connect('office');
  expect(await bridge().state()).toMatchObject({ loadedId: 'office', activeId: 'local' });
  const input = { id: 'office', name: 'Renamed', origin: 'https://office.example' };
  await bridge().save(input);
  expect(desktop.save).toHaveBeenCalledWith(input, 'office');
});

it('retries failed Local cleanup before creating a replacement owner', async () => {
  await launch();
  desktop.start.mockRejectedValueOnce(new Error('Startup failed'));
  desktop.close.mockRejectedValueOnce(new Error('Cleanup failed'));
  await bridge().connect('local');
  desktop.close.mockRejectedValueOnce(new Error('Cleanup still failed'));
  await bridge().connect('local');
  expect(desktop.start).toHaveBeenCalledOnce();
  await bridge().connect('local');
  const { createApplication } = await import('../src/server/bootstrap.js');
  expect(createApplication).toHaveBeenCalledTimes(2);
  expect(desktop.close).toHaveBeenCalledTimes(3);
  expect(desktop.start).toHaveBeenCalledTimes(2);
  expect(await bridge().state()).toMatchObject({ loadedId: 'local', error: null });
});

it('does not restart Local when quitting during retained startup cleanup', async () => {
  await launch();
  desktop.start.mockRejectedValueOnce(new Error('Startup failed'));
  desktop.close.mockRejectedValueOnce(new Error('Cleanup failed'));
  await bridge().connect('local');
  const cleanup = deferred();
  desktop.close.mockReturnValueOnce(cleanup.promise).mockReturnValueOnce(cleanup.promise);
  const retry = bridge().connect('local');
  await expect.poll(() => desktop.close.mock.calls.length).toBe(2);
  Reflect.apply(desktop.handlers.get('before-quit')!, undefined, [{ preventDefault: vi.fn() }]);
  cleanup.resolve();
  await retry;
  const { createApplication } = await import('../src/server/bootstrap.js');
  expect(createApplication).toHaveBeenCalledOnce();
  expect(desktop.start).toHaveBeenCalledOnce();
  await expect.poll(() => desktop.quit.mock.calls.length).toBe(1);
});

it.each(['pending', 'failed'] as const)(
  'opens recovery instead of focusing a %s workspace',
  async (status) => {
    await launch();
    const loading = deferred();
    desktop.load.mockImplementationOnce(async () => {
      await loading.promise;
      throw new Error('Connection timed out');
    });
    const connecting = bridge().connect('local');
    await expect.poll(() => desktop.load.mock.calls.length).toBe(2);
    if (status === 'failed') {
      loading.resolve();
      await connecting;
      desktop.open.mockClear();
    }
    desktop.handlers.get('second-instance')!();
    expect(desktop.focus).not.toHaveBeenCalled();
    expect(desktop.open).toHaveBeenCalledOnce();
    loading.resolve();
    await connecting;
  },
);

it('focuses a successfully connected workspace on a second instance', async () => {
  await launch();
  desktop.handlers.get('second-instance')!();
  expect(desktop.focus).toHaveBeenCalledOnce();
  expect(desktop.open).not.toHaveBeenCalled();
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
