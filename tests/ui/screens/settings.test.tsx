// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { App } from '../../../src/ui/App.tsx';
import { api } from '../../../src/ui/api.ts';
import { ThemeProvider } from '../../../src/ui/components/theme.tsx';
import { SettingsLayout, SettingsScreen } from '../../../src/ui/screens/settings.tsx';
import { desktop } from '../../support/ui/desktop.ts';
import { configuration, timestamp } from '../../support/ui/fixtures.ts';
import { markup, renderUi, staticUi } from '../../support/ui/render.tsx';
import { controlSession } from '../../support/ui/socket.ts';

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

it('delivers bot notices after browser permission and worker readiness', async () => {
  const sockets = controlSession();
  const showNotification = vi.fn(async () => {});
  let permission: NotificationPermission = 'default';
  const requestPermission = vi.fn(async () => (permission = 'granted'));
  vi.stubGlobal('Notification', {
    get permission() {
      return permission;
    },
    requestPermission,
  });
  let activate!: (registration: { showNotification: typeof showNotification }) => void;
  const ready = new Promise<{ showNotification: typeof showNotification }>((resolve) => {
    activate = resolve;
  });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: async () => ({}), ready },
  });

  try {
    renderUi(<App />, '/settings');
    expect(requestPermission).not.toHaveBeenCalled();
    const user = userEvent.setup();
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Enable notifications' }));
    });
    expect(screen.getByRole('status').textContent).toBe('Preparing notifications…');
    activate({ showNotification });
    expect(await screen.findByText('Notifications are on.')).toBeTruthy();

    const socket = sockets.find(({ url }) => new URL(url).pathname === '/api/ui/completions')!;
    await act(async () => {
      socket.onmessage?.(
        new MessageEvent('message', { data: '376189bf-67aa-486b-9cf3-6101e3990ec9' }),
      );
    });
    expect(showNotification).toHaveBeenCalledExactlyOnceWith(
      'Matato Pi',
      expect.objectContaining({ body: 'A bot finished work.', icon: '/avatars/1.webp' }),
    );

    permission = 'denied';
    fireEvent.focus(window);
    expect(screen.queryByText('Notifications are on.')).toBeNull();
    expect(screen.getByText(/Allow notifications in your browser/)).toBeTruthy();
    expect(requestPermission).toHaveBeenCalledTimes(1);
  } finally {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  }
});

it('reports unavailable bot notices on load when permission exists but registration fails', async () => {
  const requestPermission = vi.fn();
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: async () => Promise.reject(new Error('Worker unavailable')) },
  });

  try {
    renderUi(<SettingsScreen />, '/settings');
    expect((await screen.findByRole('alert')).textContent).toContain('Could not enable');
    expect(screen.queryByText('Notifications are on.')).toBeNull();
    expect(requestPermission).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  }
});

it('does not display a pending browser notice after the app unmounts', async () => {
  const sockets = controlSession();
  const showNotification = vi.fn(async () => {});
  let activate!: (registration: { showNotification: typeof showNotification }) => void;
  const ready = new Promise<{ showNotification: typeof showNotification }>((resolve) => {
    activate = resolve;
  });
  vi.stubGlobal('Notification', { permission: 'granted' });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: async () => ({}), ready },
  });

  try {
    const app = renderUi(<App />, '/missing');
    await act(async () => {
      sockets[0]?.onmessage?.(
        new MessageEvent('message', { data: '376189bf-67aa-486b-9cf3-6101e3990ec9' }),
      );
    });
    app.unmount();
    await act(async () => activate({ showNotification }));
    expect(showNotification).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  }
});

it('shows a desktop notice only for a valid completion ID', async () => {
  const sockets = controlSession();
  const notifyBotCompleted = vi.fn(async () => {});
  Object.assign(desktop(), { notifyBotCompleted });
  renderUi(<App />, '/settings');
  const socket = sockets.find(({ url }) => new URL(url).pathname === '/api/ui/completions')!;

  await act(async () => {
    socket.onmessage?.(new MessageEvent('message', { data: 'a'.repeat(36) }));
  });
  expect(notifyBotCompleted).not.toHaveBeenCalled();

  await act(async () => {
    socket.onmessage?.(
      new MessageEvent('message', { data: '376189bf-67aa-486b-9cf3-6101e3990ec9' }),
    );
  });
  expect(notifyBotCompleted.mock.calls).toEqual([[]]);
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

it('opens Voice from Settings and saves dictation and Listen providers independently', async () => {
  const initial = { sttProvider: 'openai', ttsProvider: 'groq' };
  const first = { sttProvider: 'groq', ttsProvider: 'groq' };
  const second = { sttProvider: 'groq', ttsProvider: 'openai' };
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ voice: initial }))
    .mockResolvedValueOnce(Response.json({ voice: first }))
    .mockResolvedValueOnce(Response.json({ voice: second }));
  vi.stubGlobal('fetch', request);
  controlSession();
  renderUi(<App />, '/settings');
  const user = userEvent.setup();
  await user.click(screen.getByRole('link', { name: 'Voice' }));

  const dictation = await screen.findByLabelText<HTMLSelectElement>('Dictation provider');
  const listen = screen.getByLabelText<HTMLSelectElement>('Listen provider');
  expect(screen.getByRole('link', { name: 'Voice' }).getAttribute('aria-current')).toBe('page');
  expect(dictation.value).toBe('openai');
  expect(listen.value).toBe('groq');
  await user.selectOptions(dictation, 'groq');
  await user.click(screen.getByRole('button', { name: 'Save providers' }));
  await screen.findByText('Voice providers saved');
  expect(request).toHaveBeenLastCalledWith(
    '/api/ui/settings/voice',
    expect.objectContaining({ method: 'PUT', body: JSON.stringify(first) }),
  );

  await user.selectOptions(listen, 'openai');
  await user.click(screen.getByRole('button', { name: 'Save providers' }));
  expect(request).toHaveBeenLastCalledWith(
    '/api/ui/settings/voice',
    expect.objectContaining({ method: 'PUT', body: JSON.stringify(second) }),
  );
});

it('stores only the submitted voice key, confirms replacements, and never redisplays key values', async () => {
  vi.spyOn(api, 'voiceSettings').mockResolvedValue({
    voice: { sttProvider: 'openai', ttsProvider: 'groq' },
  });
  const openai = { key: 'OPENAI_API_KEY', updated_at: timestamp };
  const groq = { key: 'GROQ_API_KEY', updated_at: timestamp };
  vi.mocked(api.secrets)
    .mockResolvedValueOnce({ secrets: [openai], configured: true })
    .mockResolvedValue({ secrets: [openai, groq], configured: true });
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ error: 'test-openai-key' }, { status: 500 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  controlSession();
  const { container } = renderUi(<App />, '/settings/voice');
  const user = userEvent.setup();
  const groqKey = await screen.findByLabelText<HTMLInputElement>('Groq API key');
  const openaiKey = screen.getByLabelText<HTMLInputElement>('OpenAI API key');
  expect(openaiKey.value).toBe('');
  expect(openaiKey.type).toBe('password');
  expect(groqKey.type).toBe('password');
  await user.type(groqKey, 'test-groq-key');
  await user.type(openaiKey, 'test-openai-key');
  await user.click(screen.getByRole('button', { name: 'Save Groq key' }));

  expect(await screen.findByText('Groq key saved')).toBeTruthy();
  expect(request).toHaveBeenLastCalledWith(
    '/api/ui/secrets/GROQ_API_KEY',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ value: 'test-groq-key' }),
      headers: expect.objectContaining({ 'If-None-Match': '*' }),
    }),
  );
  expect(groqKey.value).toBe('');
  expect(openaiKey.value).toBe('test-openai-key');
  await user.click(screen.getByRole('button', { name: 'Replace OpenAI key' }));
  expect(request).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: 'Confirm OpenAI key replacement' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Could not save OPENAI_API_KEY');
  expect(container.innerHTML).not.toContain('test-openai-key');
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('test-openai-key');

  await user.click(screen.getByRole('button', { name: 'Replace OpenAI key' }));
  await user.click(screen.getByRole('button', { name: 'Confirm OpenAI key replacement' }));
  expect(await screen.findByText('OpenAI key saved')).toBeTruthy();
  expect(request).toHaveBeenLastCalledWith(
    '/api/ui/secrets/OPENAI_API_KEY',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ value: 'test-openai-key' }),
      headers: expect.not.objectContaining({ 'If-None-Match': '*' }),
    }),
  );
  expect(openaiKey.value).toBe('');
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
