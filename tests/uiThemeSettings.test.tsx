// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
import { diagnosticsApi } from '../src/ui/diagnosticsApi.ts';
import { ThemeProvider } from '../src/ui/components/theme.tsx';
import { mockWorkspace } from './uiFixtures.ts';

const storageKey = 'matato-pi-theme';

beforeEach(() => {
  localStorage.clear();
  mockWorkspace();
  vi.spyOn(api, 'settings').mockResolvedValue({
    configuration: { model: null, thinking_level: 'off', timezone: 'Europe/Berlin' },
    secrets_configured: true,
  });
  vi.spyOn(api, 'saveSettings').mockResolvedValue();
  vi.spyOn(api, 'secrets').mockResolvedValue({ configured: true, secrets: [] });
  vi.spyOn(api, 'connections').mockResolvedValue({ connections: [] });
  vi.spyOn(diagnosticsApi, 'diagnostics').mockResolvedValue({
    status: 'ok',
    uptime_seconds: 60,
    sessions: { active: 0, total: 1 },
    workers: [],
    logs: [],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function mount(path: string) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

it.each(['/', '/sessions/chat'])(
  'does not show the Theme selector in workspace %s',
  async (path) => {
    mount(path);
    await screen.findByRole('textbox', { name: 'Message' });

    expect(screen.queryByRole('combobox', { name: 'Theme' })).toBeNull();
  },
);

it.each([
  ['/settings?section=secrets', 'Secrets'],
  ['/settings?section=connections', 'Settings'],
  ['/settings/channels', 'Channels'],
  ['/dashboard', 'Diagnostics'],
  ['/agents', 'Bot settings'],
  ['/agents/new', 'Bot settings'],
  ['/agents/1/edit', 'Bot settings'],
])('does not show the Theme selector on %s', async (path, heading) => {
  mount(path);
  await screen.findByRole('heading', { name: heading });

  expect(screen.queryByRole('combobox', { name: 'Theme' })).toBeNull();
});

it('shows Theme while settings are pending and persists a change immediately across navigation', async () => {
  vi.mocked(api.settings).mockReturnValue(
    new Promise<Awaited<ReturnType<typeof api.settings>>>(() => {}),
  );
  mount('/settings');

  const picker = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Theme' });

  expect(api.settings).toHaveBeenCalledOnce();
  expect(screen.getByText('Loading settings…')).toBeTruthy();
  expect(picker.value).toBe('light');
  expect(screen.queryByRole('button', { name: 'Save defaults' })).toBeNull();

  fireEvent.change(picker, { target: { value: 'dark' } });

  expect(picker.value).toBe('dark');
  expect(picker.closest('[data-theme]')?.getAttribute('data-theme')).toBe('dark');
  expect(localStorage.getItem(storageKey)).toBe('dark');
  expect(api.saveSettings).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('link', { name: 'Conversations' }));

  const composer = await screen.findByRole('textbox', { name: 'Message' });

  expect(composer.closest('[data-theme]')?.getAttribute('data-theme')).toBe('dark');
  expect(screen.queryByRole('combobox', { name: 'Theme' })).toBeNull();
  expect(localStorage.getItem(storageKey)).toBe('dark');
  expect(api.saveSettings).not.toHaveBeenCalled();
});
