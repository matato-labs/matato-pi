import type { MenuItemConstructorOptions } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';

import type { DesktopBridge, RemoteInput, RemotePreferences } from '../src/shared/desktop.ts';

type Bridge = Pick<DesktopBridge, 'workspaces' | 'connections'>;
const desktop = vi.hoisted(() => {
  const preferences: RemotePreferences = {
    activeId: 'office',
    remotes: [{ id: 'office', name: 'Office', origin: 'https://office.example' }],
  };
  return {
    preferences,
    bridge: null as Bridge | null,
    menu: [] as Array<MenuItemConstructorOptions>,
    handlers: new Map<string, (event: { preventDefault(): void }) => void>(),
    loadRegistry: vi.fn(async () => {}),
    select: vi.fn(async (_id: string) => {}),
    save: vi.fn(async (_input: RemoteInput, _loadedId?: string | null) => preferences),
    remove: vi.fn(async (_id: string) => preferences),
    start: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    load: vi.fn(
      async (_origin: string, _label: string, _current: () => boolean, _path: string) => {},
    ),
    targetOrigin: '',
    visibleOrigin: '',
    stop: vi.fn(),
    focus: vi.fn(() => true),
    confirm: vi.fn(async () => ({ response: 1 })),
    showError: vi.fn(),
    quit: vi.fn(),
  };
});

vi.mock('../src/server/bootstrap.ts', () => ({
  createApplication: vi.fn(() => ({
    close: desktop.close,
    start: async () => {
      await desktop.start();
      return {
        url: 'http://127.0.0.1:4000',
        services: {
          desktopConnections: {
            get value() {
              return structuredClone(desktop.preferences);
            },
            load: desktop.loadRegistry,
            save: desktop.save,
            remove: desktop.remove,
            select: async (id: string) => {
              await desktop.select(id);
              desktop.preferences.activeId = id;
            },
          },
        },
      };
    },
  })),
}));
vi.mock('../src/desktop/workspaceIpc.ts', () => ({
  registerWorkspaceIpc: (
    _contents: () => Electron.WebContents,
    _target: () => string,
    _local: string,
    bridge: Bridge,
  ) => {
    desktop.bridge = bridge;
  },
}));
vi.mock('../src/desktop/workspaceWindow.ts', () => ({
  WorkspaceWindow: class {
    get targetOrigin() {
      return desktop.targetOrigin;
    }
    stop = desktop.stop;
    focus = desktop.focus;
    async load(origin: string, label: string, current: () => boolean, path: string) {
      desktop.targetOrigin = origin;
      await desktop.load(origin, label, current, path);
      if (current()) desktop.visibleOrigin = origin;
    }
  },
}));
vi.mock('electron', () => ({
  safeStorage: {},
  app: {
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    on: (name: string, handler: (event: { preventDefault(): void }) => void) =>
      desktop.handlers.set(name, handler),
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
  vi.unstubAllEnvs();
  desktop.preferences = {
    activeId: 'office',
    remotes: [{ id: 'office', name: 'Office', origin: 'https://office.example' }],
  };
  desktop.bridge = null;
  desktop.handlers.clear();
  desktop.menu = [];
  desktop.visibleOrigin = '';
  desktop.targetOrigin = '';
  desktop.start.mockResolvedValue();
  desktop.close.mockResolvedValue();
  desktop.loadRegistry.mockResolvedValue();
  desktop.load.mockResolvedValue();
  desktop.confirm.mockResolvedValue({ response: 1 });
});

function bridge() {
  if (!desktop.bridge) throw new Error('Desktop IPC bridge missing');
  return desktop.bridge;
}

async function launch() {
  await import('../src/desktop/main.ts');
  await expect.poll(() => desktop.select.mock.calls.length).toBe(1);
}

function item(label: string) {
  const menu = desktop.menu.find((entry) => entry.label === 'Workspace')?.submenu;
  if (!Array.isArray(menu)) throw new Error('No workspace menu');
  const result = menu.find((entry) => entry.label === label);
  if (!result) throw new Error(`Missing menu item ${label}`);
  return result;
}

function click(label: string) {
  Reflect.apply(item(label).click!, undefined, []);
}

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function quit() {
  const event = { preventDefault: vi.fn() };
  desktop.handlers.get('before-quit')!(event);
  return event;
}

it('always starts Local before loading a saved remote and returns only selector metadata', async () => {
  await launch();
  expect(desktop.start).toHaveBeenCalledOnce();
  expect(desktop.start.mock.invocationCallOrder[0]).toBeLessThan(
    desktop.loadRegistry.mock.invocationCallOrder[0]!,
  );
  expect(desktop.load).toHaveBeenCalledExactlyOnceWith(
    'https://office.example',
    'Office',
    expect.any(Function),
    '/',
  );
  expect(await bridge().workspaces.state()).toEqual({
    targets: [
      { id: 'local', name: 'Local' },
      { id: 'office', name: 'Office' },
    ],
    loadedId: 'office',
    pendingId: null,
    local: false,
    error: null,
  });
  expect(item('Office').checked).toBe(true);
});

it.each([undefined, '4123'])('uses the default Local port or explicit PORT: %s', async (port) => {
  if (port) vi.stubEnv('PORT', port);
  else vi.stubEnv('PORT', '4000');
  await launch();
  const { createApplication } = await import('../src/server/bootstrap.ts');
  expect(createApplication).toHaveBeenCalledExactlyOnceWith({
    port: Number(port ?? 4000),
    externalOrigin: process.env.MATATO_PI_EXTERNAL_ORIGIN,
    readLegacyDesktopKey: expect.any(Function),
  });
});

it('shows actionable migration recovery errors before creating a workspace', async () => {
  const { SecretMigrationError } = await import('../src/storage/secretMigration.ts');
  desktop.start.mockRejectedValueOnce(new SecretMigrationError('Restore the original vault key.'));
  await import('../src/desktop/main.ts');
  await expect
    .poll(() => desktop.showError.mock.calls)
    .toEqual([['Matato Pi could not start', 'Restore the original vault key.']]);
  expect(desktop.load).not.toHaveBeenCalled();
});

it('returns Local through the native menu and reuses its backend across switches', async () => {
  await launch();
  click('Local');
  await expect.poll(() => desktop.preferences.activeId).toBe('local');
  await bridge().workspaces.connect('office');
  await bridge().workspaces.connect('local');
  expect(desktop.start).toHaveBeenCalledOnce();
  expect(desktop.close).not.toHaveBeenCalled();
  expect(desktop.visibleOrigin).toBe('http://127.0.0.1:4000');
  expect(desktop.confirm).toHaveBeenCalledWith(
    expect.objectContaining({ detail: expect.stringContaining('Work continues') }),
  );
});

it('opens connection management in the normal Local settings page, not another window', async () => {
  await launch();
  click('Local connection settings…');
  await expect.poll(() => desktop.load.mock.calls.length).toBe(2);
  expect(desktop.load).toHaveBeenLastCalledWith(
    'http://127.0.0.1:4000',
    'Local',
    expect.any(Function),
    '/settings?section=connections',
  );
});

it('returns to Local settings on remote failure and can retry the saved remote', async () => {
  desktop.load.mockRejectedValueOnce(new Error('Sensitive certificate failure'));
  await import('../src/desktop/main.ts');
  await expect.poll(() => desktop.load.mock.calls.length).toBe(2);
  await expect.poll(async () => (await bridge().workspaces.state()).pendingId).toBeNull();
  expect(desktop.visibleOrigin).toBe('http://127.0.0.1:4000');
  expect(desktop.start).toHaveBeenCalledOnce();
  expect(desktop.select).not.toHaveBeenCalled();
  expect(await bridge().workspaces.state()).toMatchObject({
    loadedId: 'local',
    local: true,
    error: expect.stringContaining('Could not connect'),
  });
  expect(JSON.stringify(await bridge().workspaces.state())).not.toContain('Sensitive');
  click('Retry selected connection');
  await expect.poll(() => desktop.visibleOrigin).toBe('https://office.example');
});

it('does not navigate or stop work after a cancelled switch', async () => {
  await launch();
  desktop.confirm.mockResolvedValueOnce({ response: 0 });
  await bridge().workspaces.connect('local');
  expect(desktop.load).toHaveBeenCalledOnce();
  expect(desktop.stop).toHaveBeenCalledOnce();
  expect(desktop.close).not.toHaveBeenCalled();
});

it('lets a newer Local selection supersede a pending remote navigation', async () => {
  await launch();
  await bridge().workspaces.connect('local');
  const loading = deferred();
  desktop.load.mockReturnValueOnce(loading.promise);
  const connecting = bridge().workspaces.connect('office');
  await expect.poll(() => desktop.load.mock.calls.length).toBe(3);
  await bridge().workspaces.connect('local');
  loading.resolve();
  await connecting;
  expect(desktop.visibleOrigin).toBe('http://127.0.0.1:4000');
  expect(await bridge().workspaces.state()).toMatchObject({
    loadedId: 'local',
    pendingId: null,
    error: null,
  });
});

it.each(['save', 'remove'] as const)(
  'blocks switching during a registry %s and recovers after failure',
  async (operation) => {
    await launch();
    await bridge().workspaces.connect('local');
    const write = deferred();
    desktop[operation].mockImplementationOnce(async () => {
      await write.promise;
      throw new Error('Write failed');
    });
    const changing =
      operation === 'save'
        ? bridge().connections.save({ name: 'Home', origin: 'https://home.example' })
        : bridge().connections.remove('office');
    const failed = expect(changing).rejects.toThrow('Write failed');
    expect(item('Office').enabled).toBe(false);
    await bridge().workspaces.connect('office');
    expect(desktop.load).toHaveBeenCalledTimes(2);
    await expect(
      bridge().connections.save({ name: 'Other', origin: 'https://other.example' }),
    ).rejects.toThrow('Wait');
    write.resolve();
    await failed;
    expect(item('Office').enabled).toBe(true);
    await bridge().workspaces.connect('office');
    expect(desktop.visibleOrigin).toBe('https://office.example');
  },
);

it('serializes switch confirmations and blocks edits while a confirmation is open', async () => {
  await launch();
  const confirmation = deferred();
  desktop.confirm.mockImplementationOnce(async () => {
    await confirmation.promise;
    return { response: 1 };
  });
  const connecting = bridge().workspaces.connect('local');
  await bridge().workspaces.connect('office');
  await expect(bridge().connections.remove('office')).rejects.toThrow('Wait');
  expect(desktop.confirm).toHaveBeenCalledOnce();
  confirmation.resolve();
  await connecting;
  expect(desktop.visibleOrigin).toBe('http://127.0.0.1:4000');
});

it('still loads Local when its connection records are invalid and blocks registry writes', async () => {
  desktop.loadRegistry.mockRejectedValueOnce(new Error('Invalid records'));
  await import('../src/desktop/main.ts');
  await expect.poll(() => desktop.visibleOrigin).toBe('http://127.0.0.1:4000');
  expect(item('Local').enabled).toBe(true);
  await expect(bridge().connections.list()).rejects.toThrow('Local connection records');
  await expect(
    bridge().connections.save({ name: 'Home', origin: 'https://home.example' }),
  ).rejects.toThrow('Local connection records');
});

it('retains ownership after failed startup and retries shutdown without opening a workspace', async () => {
  desktop.start.mockRejectedValueOnce(new Error('Sensitive startup failure'));
  await import('../src/desktop/main.ts');
  await expect.poll(() => desktop.showError.mock.calls.length).toBe(1);
  expect(desktop.load).not.toHaveBeenCalled();
  desktop.close.mockRejectedValueOnce(new Error('Sensitive shutdown failure'));
  quit();
  await expect.poll(() => desktop.showError.mock.calls.length).toBe(2);
  expect(desktop.quit).not.toHaveBeenCalled();
  expect(JSON.stringify(desktop.showError.mock.calls)).not.toContain('Sensitive');
  quit();
  await expect.poll(() => desktop.quit.mock.calls.length).toBe(1);
  expect(desktop.close).toHaveBeenCalledTimes(2);
  expect(quit().preventDefault).not.toHaveBeenCalled();
});

it('repeated quit cannot bypass cleanup and pending startup cannot open a workspace after quit', async () => {
  const starting = deferred();
  const closing = deferred();
  desktop.start.mockReturnValueOnce(starting.promise);
  desktop.close.mockReturnValueOnce(closing.promise);
  await import('../src/desktop/main.ts');
  await expect.poll(() => desktop.start.mock.calls.length).toBe(1);
  quit();
  quit();
  expect(desktop.close).toHaveBeenCalledOnce();
  starting.resolve();
  await Promise.resolve();
  expect(desktop.load).not.toHaveBeenCalled();
  expect(desktop.quit).not.toHaveBeenCalled();
  closing.resolve();
  await expect.poll(() => desktop.quit.mock.calls.length).toBe(1);
});
