// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { RemoteConnections } from '../src/domain/desktopConnections/index.ts';
import type { DesktopBridge, RemotePreferences, WorkspaceState } from '../src/shared/desktop.ts';
import { SettingsScreen } from '../src/ui/screens/settings.tsx';
import { WorkspaceSelector } from '../src/ui/components/workspaceSelector.tsx';
import { SidebarActionsContext } from '../src/ui/components/actions.tsx';
import { api } from '../src/ui/api.ts';

let registry: RemoteConnections;
let local: boolean;
let bridge: DesktopBridge;
let stored: RemotePreferences;

function state(): WorkspaceState {
  return {
    targets: [
      { id: 'local', name: 'Local' },
      ...registry.value.remotes.map(({ id, name }) => ({ id, name })),
    ],
    loadedId: local ? 'local' : (registry.value.remotes[0]?.id ?? 'office'),
    pendingId: null,
    local,
    error: null,
  };
}

beforeEach(async () => {
  localStorage.clear();
  stored = { activeId: 'local', remotes: [] };
  registry = new RemoteConnections({
    read: () => structuredClone(stored),
    write: (value) => {
      stored = structuredClone(value);
    },
  });
  await registry.load();
  local = true;
  bridge = {
    platform: 'linux',
    sandboxed: true,
    contextIsolated: true,
    workspaces: {
      state: vi.fn(async () => state()),
      connect: vi.fn(async (id) => {
        await registry.select(id);
        local = id === 'local';
        return state();
      }),
    },
    connections: {
      list: vi.fn(async () => registry.value),
      save: vi.fn((input) => registry.save(input)),
      remove: vi.fn((id) => registry.remove(id)),
    },
  };
  vi.stubGlobal('desktop', bridge);
  vi.spyOn(api, 'settings').mockResolvedValue({
    configuration: { model: null, thinking_level: 'off', timezone: 'Europe/Berlin' },
    secrets_configured: false,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(section = 'connections') {
  return render(
    <MemoryRouter initialEntries={[`/settings?section=${section}`]}>
      <SettingsScreen />
    </MemoryRouter>,
  );
}

function renderSelector() {
  return render(
    <MemoryRouter>
      <WorkspaceSelector />
    </MemoryRouter>,
  );
}

it('keeps workspace actions compact within a sidebar and preserves selection labels', async () => {
  const outerKeyDown = vi.fn();
  render(
    <MemoryRouter>
      <SidebarActionsContext value={true}>
        <div onKeyDown={outerKeyDown}>
          <WorkspaceSelector />
        </div>
      </SidebarActionsContext>
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Local'));
  const trigger = screen.getByRole('button', { name: 'Switch machine' });
  expect(trigger.querySelectorAll('svg')).toHaveLength(1);
  expect(trigger.textContent).toBe('');
  expect(trigger.className).toContain('w-11 min-w-11');
  fireEvent.focus(trigger);
  expect(screen.getByRole('tooltip').textContent).toBe('Switch machine');
  trigger.closest('details')!.open = true;
  expect(screen.getByRole('option', { name: 'Local' })).toBeTruthy();
  const manage = screen.getByRole('link', { name: 'Manage connections' });
  expect(manage.querySelector('span')?.className).toBe('hidden');
  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(trigger.closest('details')!.open).toBe(false);
  expect(document.activeElement).toBe(trigger);
  expect(outerKeyDown).not.toHaveBeenCalled();
  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(outerKeyDown).toHaveBeenCalledOnce();
});

function iconButton(name: string) {
  const button = screen.getByRole('button', { name });

  expect(button.getAttribute('aria-label')).toBe(name);
  expect(button.textContent).toContain(name);
  expect(button.classList.contains('min-h-11')).toBe(true);
  expect(button.querySelectorAll('svg')).toHaveLength(1);
  expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

  return button;
}

async function fill(name: string, origin: string) {
  fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
    target: { value: name },
  });
  fireEvent.change(screen.getByLabelText(/Server URL/), { target: { value: origin } });
  fireEvent.click(iconButton('Save connection'));
}

it('edits connection records in normal Local settings without switching the workspace', async () => {
  mount();
  await screen.findByText('No remote connections saved.');
  expect(screen.getByRole('navigation', { name: 'Settings' })).toBeTruthy();
  await fill('Office', 'https://OFFICE.example/');
  await screen.findByText('Office');
  expect(stored.remotes[0]).toMatchObject({ name: 'Office', origin: 'https://office.example' });
  expect(stored.activeId).toBe('local');
  expect(bridge.workspaces.connect).not.toHaveBeenCalled();
  const id = stored.remotes[0]!.id;
  fireEvent.click(iconButton('Edit Office'));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
    target: { value: 'Discard' },
  });
  fireEvent.click(iconButton('Cancel edit'));
  expect(stored.remotes[0]!.name).toBe('Office');
  expect(((await screen.findByRole('textbox', { name: 'Name' })) as HTMLInputElement).value).toBe(
    '',
  );
  fireEvent.click(iconButton('Edit Office'));
  await fill('Work', 'https://work.example');
  await screen.findByText('Work');
  expect(stored.remotes[0]).toEqual({ id, name: 'Work', origin: 'https://work.example' });
  fireEvent.click(iconButton('Delete Work'));
  expect(screen.getByText('Delete connection?')).toBeTruthy();
  expect(document.activeElement).toBe(iconButton('Cancel deletion'));
  expect(stored.remotes).toHaveLength(1);
  fireEvent.click(iconButton('Cancel deletion'));
  expect(stored.remotes).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Confirm delete Work' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete Work' }));
  fireEvent.click(iconButton('Delete Work'));
  fireEvent.click(iconButton('Confirm delete Work'));
  await screen.findByText('Connection deleted');
  expect(stored.remotes).toEqual([]);
});

it('retains invalid input and displays validation feedback without writing', async () => {
  mount();
  await screen.findByText('No remote connections saved.');
  await fill('Office', 'http://office.example');
  expect((await screen.findByRole('alert')).textContent).toContain('HTTPS origin');
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Office');
  expect(stored.remotes).toEqual([]);
});

it('never requests the Local registry from remote settings, including a direct connection-section URL', async () => {
  local = false;
  const view = mount('general');
  await screen.findByRole('button', { name: 'Save defaults' });
  expect(screen.queryByRole('link', { name: 'Desktop connections' })).toBeNull();
  expect(api.settings).toHaveBeenCalled();
  view.unmount();
  mount();
  await screen.findByText(/Switch to Local to edit/);
  expect(
    screen.getByText(/Open Conversations, then use Switch machine to select Local/),
  ).toBeTruthy();
  expect(
    screen
      .getAllByRole('link', { name: 'Conversations' })
      .every((link) => link.getAttribute('href') === '/'),
  ).toBe(true);
  expect(bridge.connections.list).not.toHaveBeenCalled();
  expect(screen.queryByLabelText(/Server URL/)).toBeNull();
});

it.each([true, false])(
  'opens the machine switcher in Local=%s and closes after a successful switch',
  async (selectedLocal) => {
    await registry.save({ name: 'Office', origin: 'https://office.example' });
    local = selectedLocal;
    renderSelector();
    const trigger = screen.getByRole('button', { name: 'Switch machine' });
    await waitFor(() => expect(trigger.textContent).toContain(selectedLocal ? 'Local' : 'Office'));
    expect(trigger.querySelectorAll('svg')).toHaveLength(2);
    expect(trigger.classList.contains('px-3')).toBe(true);
    fireEvent.focus(trigger);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(trigger.closest('details')?.open).toBe(false);
    fireEvent.click(trigger);
    expect(trigger.closest('details')?.open).toBe(true);
    const select = await screen.findByRole('combobox', { name: 'Workspace' });
    await waitFor(() => expect(select.hasAttribute('disabled')).toBe(false));
    expect(screen.getByRole('option', { name: 'Local' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Office' })).toBeTruthy();
    if (selectedLocal)
      expect(screen.getByRole('link', { name: 'Manage connections' }).getAttribute('href')).toBe(
        '/settings?section=connections',
      );
    else {
      expect(screen.queryByRole('link', { name: 'Manage connections' })).toBeNull();
      expect(screen.getByText('Switch to Local to manage desktop connections.')).toBeTruthy();
    }
    const id = selectedLocal ? registry.value.remotes[0]!.id : 'local';
    fireEvent.change(select, { target: { value: id } });
    await waitFor(() => expect(bridge.workspaces.connect).toHaveBeenCalledExactlyOnceWith(id));
    await waitFor(() => expect(trigger.closest('details')?.open).toBe(false));
    expect(document.activeElement).toBe(trigger);
    expect(stored.activeId).toBe(id);
    expect(bridge.connections.list).not.toHaveBeenCalled();
  },
);

it('closes the machine switcher with Escape and returns focus to its trigger', async () => {
  renderSelector();
  const trigger = screen.getByRole('button', { name: 'Switch machine' });
  fireEvent.click(trigger);
  const select = await screen.findByRole('combobox', { name: 'Workspace' });
  await waitFor(() => expect(select.hasAttribute('disabled')).toBe(false));
  select.focus();
  fireEvent.keyDown(select, { key: 'Escape' });
  expect(trigger.closest('details')?.open).toBe(false);
  expect(document.activeElement).toBe(trigger);
  expect(bridge.workspaces.connect).not.toHaveBeenCalled();
});

it.each(['rejected', 'returned'])(
  'keeps the machine switcher open after a %s connection error',
  async (failure) => {
    await registry.save({ name: 'Office', origin: 'https://office.example' });
    const error = 'Could not connect to Office';
    if (failure === 'rejected') {
      vi.mocked(bridge.workspaces.connect).mockRejectedValueOnce(new Error(error));
    } else {
      vi.mocked(bridge.workspaces.connect).mockResolvedValueOnce({ ...state(), error });
      vi.mocked(bridge.workspaces.state).mockResolvedValue({ ...state(), error });
    }
    renderSelector();
    const trigger = screen.getByRole('button', { name: 'Switch machine' });
    fireEvent.click(trigger);
    const select = await screen.findByRole('combobox', { name: 'Workspace' });
    await waitFor(() => expect(select.hasAttribute('disabled')).toBe(false));
    fireEvent.change(select, { target: { value: registry.value.remotes[0]!.id } });
    expect((await screen.findByRole('alert')).textContent).toContain(error);
    expect(trigger.closest('details')?.open).toBe(true);
    await waitFor(() => expect(select.hasAttribute('disabled')).toBe(false));
    expect((select as HTMLSelectElement).value).toBe('local');
    expect(stored.activeId).toBe('local');
  },
);

it('keeps workspace-list feedback and retry inside the machine switcher', async () => {
  vi.mocked(bridge.workspaces.state).mockRejectedValueOnce(new Error('Workspace list unavailable'));
  renderSelector();
  const trigger = screen.getByRole('button', { name: 'Switch machine' });
  fireEvent.click(trigger);
  expect((await screen.findByRole('alert')).textContent).toContain('Workspace list unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry workspace list' }));
  const select = await screen.findByRole('combobox', { name: 'Workspace' });
  await waitFor(() => expect(select.hasAttribute('disabled')).toBe(false));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(trigger.closest('details')?.open).toBe(true);
});

it('announces switch progress while retaining the loaded machine name until the actual swap', async () => {
  await registry.save({ name: 'Office', origin: 'https://office.example' });
  let finish!: (value: WorkspaceState) => void;
  vi.mocked(bridge.workspaces.connect).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  renderSelector();
  const trigger = screen.getByRole('button', { name: 'Switch machine' });
  await waitFor(() => expect(trigger.textContent).toBe('Local'));
  fireEvent.click(trigger);
  const select = screen.getByRole('combobox', { name: 'Workspace' });
  const id = registry.value.remotes[0]!.id;
  fireEvent.change(select, { target: { value: id } });
  expect(screen.getByText('Connecting to Office… Still using Local.')).toBeTruthy();
  expect(trigger.textContent).toBe('Local');
  expect(trigger.getAttribute('aria-busy')).toBe('true');
  expect(select.hasAttribute('disabled')).toBe(true);
  await registry.select(id);
  local = false;
  await act(async () => finish(state()));
  await waitFor(() => expect(trigger.textContent).toBe('Office'));
  expect(trigger.getAttribute('aria-busy')).toBe('false');
  expect(trigger.closest('details')?.open).toBe(false);
  expect(document.activeElement).toBe(trigger);
});

it('does not render the machine switcher on the web', () => {
  vi.stubGlobal('desktop', undefined);
  const view = renderSelector();
  expect(view.container.childElementCount).toBe(0);
  expect(bridge.workspaces.state).not.toHaveBeenCalled();
});

it('reports connection-list failures and retries in place', async () => {
  vi.mocked(bridge.connections.list).mockRejectedValueOnce(new Error('Database unavailable'));
  mount();
  expect((await screen.findByRole('alert')).textContent).toContain('Database unavailable');
  fireEvent.click(iconButton('Retry connections'));
  await screen.findByText('No remote connections saved.');
  expect(bridge.connections.list).toHaveBeenCalledTimes(2);
});
