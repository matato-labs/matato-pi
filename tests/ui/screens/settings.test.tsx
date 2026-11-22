// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { ThemeProvider } from '../../../src/ui/components/theme.tsx';
import { SettingsLayout, SettingsScreen } from '../../../src/ui/screens/settings.tsx';
import { configuration } from '../../support/ui/fixtures.ts';
import { markup, renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders settings navigation with the active section', () => {
  expect(
    staticUi(
      <SettingsLayout section="diagnostics">
        <p>Runtime diagnostics</p>
      </SettingsLayout>,
    ),
  ).toMatchSnapshot();
});

it('renders seeded general defaults after models and settings load', async () => {
  const { container } = renderUi(
    <ThemeProvider>
      <SettingsScreen />
    </ThemeProvider>,
    '/settings',
  );
  const model = await screen.findByLabelText('Model');
  await within(model).findByRole('option', { name: 'Claude Sonnet (anthropic)' });
  expect(markup(container.querySelector('main')!)).toMatchSnapshot();
});

it('enables bot notices after the browser grants permission', async () => {
  vi.stubGlobal('Notification', {
    permission: 'default',
    requestPermission: async () => 'granted',
  });
  const registration = Promise.resolve({});
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: () => registration, ready: registration },
  });

  try {
    renderUi(<SettingsScreen />, '/settings');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Enable notifications' }));
    expect(await screen.findByText('Notifications are on.')).toBeTruthy();
  } finally {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  }
});

it('preserves a rejected settings draft across remount, focuses the invalid field, and saves a correction', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'Timezone unavailable',
          errors: { timezone: ['Choose another timezone'] },
        }),
        { status: 422 },
      ),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  const tree = (
    <ThemeProvider>
      <SettingsScreen />
    </ThemeProvider>
  );
  const ui = renderUi(tree, '/settings');
  const timezone = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Timezone' });
  const user = userEvent.setup();
  fireEvent.change(timezone, { target: { value: 'Asia/Tokyo' } });
  expect(request).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save defaults' }));
  expect(screen.getByRole('alert').textContent).toBe('Timezone unavailable');
  expect(timezone.value).toBe('Asia/Tokyo');
  expect(document.activeElement).toBe(timezone);
  expect(timezone.getAttribute('aria-invalid')).toBe('true');
  expect(request).toHaveBeenCalledWith(
    '/api/ui/settings',
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ ...configuration, timezone: 'Asia/Tokyo' }),
    }),
  );
  act(() => window.dispatchEvent(new Event('pagehide')));
  ui.unmount();

  renderUi(tree, '/settings');
  await screen.findByText('Recovered your unsaved settings draft.');
  const recovered = screen.getByRole<HTMLInputElement>('combobox', { name: 'Timezone' });
  expect(recovered.value).toBe('Asia/Tokyo');
  fireEvent.change(recovered, { target: { value: 'UTC' } });
  await user.click(screen.getByRole('button', { name: 'Save defaults' }));
  await screen.findByText('Project defaults saved');
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith(
    '/api/ui/settings',
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ ...configuration, timezone: 'UTC' }),
    }),
  );
  const key = `pi-form-draft:${JSON.stringify([location.origin, 'web', 'settings:defaults'])}`;
  expect(localStorage.getItem(key)).toBeNull();
});

it('renders seeded secret metadata without stored values', async () => {
  const { container } = renderUi(<SettingsScreen />, '/settings?section=secrets');
  await screen.findByText('SEARCH_API_KEY');
  expect(markup(container)).toMatchSnapshot();
});

it('renders empty secrets with unavailable credential storage', async () => {
  vi.mocked(api.secrets).mockResolvedValue({ secrets: [], configured: false });
  const { container } = renderUi(<SettingsScreen />, '/settings?section=secrets');
  await screen.findByText('No secrets saved yet.');
  expect(markup(container)).toMatchSnapshot();
});

it('renders settings load failure with retry', async () => {
  vi.mocked(api.settings).mockRejectedValue(new Error('Could not load workspace defaults.'));
  const { container } = renderUi(
    <ThemeProvider>
      <SettingsScreen />
    </ThemeProvider>,
  );
  await screen.findByRole('alert');
  expect(markup(container.querySelector('main')!)).toMatchSnapshot();
});
