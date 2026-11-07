// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
import { diagnosticsApi } from '../src/ui/diagnosticsApi.ts';
import { type Connection } from '../src/ui/apiTypes.ts';
import { mockWorkspace } from './uiFixtures.ts';

beforeEach(() => {
  localStorage.clear();
  mockWorkspace();
  vi.spyOn(api, 'settings').mockResolvedValue({
    configuration: { model: 'test/model', thinking_level: 'off', timezone: 'Europe/Berlin' },
    secrets_configured: true,
  });
  vi.spyOn(api, 'saveSettings').mockResolvedValue();
  vi.spyOn(api, 'secrets').mockResolvedValue({
    configured: true,
    secrets: [{ key: 'service.apiKey', updated_at: '2026-06-16T12:00:00Z' }],
  });
  vi.spyOn(api, 'deleteSecret').mockResolvedValue();
  vi.spyOn(api, 'connections').mockResolvedValue({ connections: [] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function iconButton(name: string) {
  const button = screen.getByRole('button', { name });

  expect(button.getAttribute('aria-label')).toBe(name);
  expect(button.textContent).toContain(name);
  expect(button.classList.contains('min-h-11')).toBe(true);
  expect(button.querySelectorAll('svg')).toHaveLength(1);
  expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

  return button;
}

it('keeps the save action stable and preserves edits made during the save', async () => {
  let finish = () => {};
  vi.mocked(api.saveSettings).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  mount('/settings');
  await screen.findByRole('button', { name: 'Save defaults' });

  const navigation = within(screen.getByRole('navigation', { name: 'Settings' }));
  for (const name of ['Settings', 'Channels', 'Secrets', 'Diagnostics']) {
    expect(navigation.getByRole('link', { name }).textContent).toBe(name);
  }

  fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), {
    target: { value: 'test/model' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Thinking level' }), {
    target: { value: 'high' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Timezone' }), {
    target: { value: 'America/New_York' },
  });
  const save = iconButton('Save defaults');
  fireEvent.click(save);

  expect(api.saveSettings).toHaveBeenCalledExactlyOnceWith({
    model: 'test/model',
    thinking_level: 'high',
    timezone: 'America/New_York',
  });
  expect(iconButton('Save defaults')).toBe(save);
  expect(save.hasAttribute('disabled')).toBe(true);
  expect(save.getAttribute('aria-busy')).toBe('true');
  fireEvent.change(screen.getByRole('combobox', { name: 'Timezone' }), {
    target: { value: 'Asia/Tokyo' },
  });

  await act(async () => finish());
  await screen.findByText('Project defaults saved');
  expect(iconButton('Save defaults')).toBe(save);
  expect(save.hasAttribute('disabled')).toBe(false);
  expect(save.getAttribute('aria-busy')).toBe('false');
  expect((screen.getByLabelText('Timezone') as HTMLInputElement).value).toBe('Asia/Tokyo');
  fireEvent.click(screen.getByRole('link', { name: 'Secrets' }));
  await screen.findByText('service.apiKey');
  fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
  expect(((await screen.findByLabelText('Timezone')) as HTMLInputElement).value).toBe('Asia/Tokyo');
  expect(screen.getByText('Recovered your unsaved settings draft.')).toBeTruthy();
});

it.each([
  ['settings', '/settings', 'Save defaults'],
  ['models', '/settings', 'Test model (test)'],
  ['secrets', '/settings?section=secrets', 'service.apiKey'],
  ['connections', '/settings/channels', 'Save and connect'],
] as const)('retries %s through an accessible compact icon', async (method, path, restored) => {
  vi.mocked(api[method]).mockRejectedValueOnce(new Error('Temporarily unavailable'));
  mount(path);
  await screen.findByText(
    method === 'models' ? /Could not load available models/ : 'Temporarily unavailable',
  );
  fireEvent.click(iconButton('Retry'));
  if (method === 'models') {
    await screen.findByRole('option', { name: restored });
  } else if (method === 'settings' || method === 'connections') {
    await screen.findByRole('button', { name: restored });
  } else {
    await screen.findByText(restored);
  }
  expect(api[method]).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

it('keeps secret confirmation text and a visible destructive action', async () => {
  mount('/settings?section=secrets');
  await screen.findByText('service.apiKey');
  fireEvent.click(iconButton('Delete service.apiKey'));
  expect(screen.getByText(/Delete service.apiKey permanently\?/)).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  iconButton('Delete');
  expect(api.deleteSecret).not.toHaveBeenCalled();
  fireEvent.click(iconButton('Cancel'));
  expect(screen.queryByText(/Delete service.apiKey permanently\?/)).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Delete service.apiKey' }),
  );
  expect(api.deleteSecret).not.toHaveBeenCalled();

  fireEvent.click(iconButton('Delete service.apiKey'));
  vi.mocked(api.secrets).mockResolvedValue({ configured: true, secrets: [] });
  fireEvent.click(iconButton('Delete'));
  await screen.findByText('No secrets saved yet.');
  expect(api.deleteSecret).toHaveBeenCalledExactlyOnceWith('service.apiKey');
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Secrets' }));
});

it.each(['telegram', 'discord'] as const)(
  'keeps %s text save and revoke actions with familiar secondary icons',
  async (provider) => {
    const connection: Connection = {
      id: 3,
      provider,
      state: 'connected',
      allowed_sender_ids: ['123'],
      allowed_destination_ids: [],
      credentials_configured: true,
    };
    vi.mocked(api.connections).mockResolvedValue({ connections: [connection] });
    vi.spyOn(api, 'saveConnection').mockResolvedValue({ connection });
    vi.spyOn(api, 'disconnect').mockResolvedValue();
    vi.spyOn(api, 'revokeConnection').mockResolvedValue();
    mount(`/settings/channels?integration=${provider}`);
    await screen.findByLabelText(/Allow list/);

    for (const name of ['Telegram', 'Discord']) {
      expect(screen.getByRole('link', { name }).textContent).toBe(name);
    }
    fireEvent.change(screen.getByLabelText(/Allow list/), { target: { value: '123\n456' } });
    fireEvent.click(iconButton('Save and connect'));
    await screen.findByText('Integration connected.');
    expect(api.saveConnection).toHaveBeenCalledExactlyOnceWith(
      { provider, allowed_sender_ids: ['123', '456'] },
      3,
    );

    vi.mocked(api.connections).mockResolvedValue({
      connections: [{ ...connection, state: 'disconnected' }],
    });
    fireEvent.click(iconButton('Disconnect'));
    await screen.findByText('Integration disconnected.');
    expect(api.disconnect).toHaveBeenCalledExactlyOnceWith(3);
    await waitFor(() => expect(iconButton('Disconnect').hasAttribute('disabled')).toBe(true));

    fireEvent.click(iconButton('Revoke integration'));
    expect(screen.getByText(/Revoke this integration\? Its saved credential/)).toBeTruthy();
    expect(document.activeElement).toBe(iconButton('Cancel'));
    expect(api.revokeConnection).not.toHaveBeenCalled();
    fireEvent.click(iconButton('Cancel'));
    expect(screen.queryByText(/Revoke this integration\?/)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Revoke integration' }));
    expect(api.revokeConnection).not.toHaveBeenCalled();

    fireEvent.click(iconButton('Revoke integration'));
    vi.mocked(api.connections).mockResolvedValue({
      connections: [{ ...connection, state: 'disconnected', credentials_configured: false }],
    });
    fireEvent.click(iconButton('Revoke'));
    await screen.findByText('Integration revoked. Enter a new bot token to reconnect.');
    expect(api.revokeConnection).toHaveBeenCalledExactlyOnceWith(3);
  },
);

it('refreshes diagnostics with an icon without changing the live updates checkbox', async () => {
  vi.spyOn(diagnosticsApi, 'diagnostics').mockResolvedValue({
    status: 'healthy',
    uptime_seconds: 1,
    sessions: { active: 0, total: 2 },
    workers: [],
    logs: [],
  });
  mount('/dashboard');
  await screen.findByText('healthy');
  const live = screen.getByRole('checkbox', {
    name: 'Live updates every 5 seconds',
  }) as HTMLInputElement;
  expect(live.checked).toBe(true);
  expect(live.getAttribute('type')).toBe('checkbox');
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  fireEvent.click(live);
  expect(live.checked).toBe(false);
  await act(async () => vi.advanceTimersByTime(5000));
  expect(diagnosticsApi.diagnostics).toHaveBeenCalledTimes(1);

  fireEvent.click(iconButton('Refresh'));
  await act(async () => {});
  expect(diagnosticsApi.diagnostics).toHaveBeenCalledTimes(2);
  expect(live.checked).toBe(false);

  fireEvent.click(live);
  await act(async () => vi.advanceTimersByTime(5000));
  expect(diagnosticsApi.diagnostics).toHaveBeenCalledTimes(3);
  expect(live.checked).toBe(true);
});
