// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { ApiError } from '../src/ui/apiRequest.ts';
import { api } from '../src/ui/api.ts';
import { type Connection } from '../src/ui/apiTypes.ts';
import { socketReads, agent, mockWorkspace } from './uiFixtures.ts';

beforeEach(() => {
  localStorage.clear();
  mockWorkspace();
  vi.spyOn(api, 'settings').mockResolvedValue({
    configuration: { model: 'saved/model', thinking_level: 'off', timezone: 'Europe/Berlin' },
    secrets_configured: true,
  });
  vi.spyOn(api, 'saveSettings').mockResolvedValue();
  vi.spyOn(api, 'secrets').mockResolvedValue({
    configured: true,
    secrets: [{ key: 'service.apiKey', updated_at: '2026-06-16T12:00:00Z' }],
  });
  vi.spyOn(api, 'deleteSecret').mockResolvedValue();
  vi.spyOn(api, 'putSecret').mockResolvedValue();
  vi.spyOn(api, 'saveAgent').mockResolvedValue({ agent });
  vi.spyOn(api, 'deleteAgent').mockResolvedValue();
  vi.spyOn(api, 'connections').mockResolvedValue({ connections: [] });
  vi.spyOn(api, 'connect').mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

it('hides desktop connection settings in a normal web browser', () => {
  mount('/settings');

  expect(screen.queryByRole('link', { name: 'Desktop connections' })).toBeNull();
});

it('returns from Channels to Settings without a Bots menu entry', async () => {
  mount('/settings/channels');
  await screen.findByRole('heading', { name: 'Channels' });

  const back = screen.getByRole('link', { name: 'Settings' });

  expect(back.getAttribute('href')).toBe('/settings');
  expect(screen.queryByRole('link', { name: 'Conversations' })).toBeNull();

  fireEvent.click(back);
  await screen.findByRole('button', { name: 'Save defaults' });

  expect(screen.getByRole('navigation', { name: 'Settings' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Bots' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Conversations' }).getAttribute('href')).toBe('/');
});

it('retains an unavailable model and recovers unsaved defaults across sections', async () => {
  mount('/settings');

  const model = await screen.findByRole('combobox', { name: 'Model' });

  expect((model as HTMLSelectElement).value).toBe('saved/model');

  fireEvent.change(await screen.findByRole('combobox', { name: 'Thinking level' }), {
    target: { value: 'high' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save defaults' }));
  await waitFor(() =>
    expect(api.saveSettings).toHaveBeenCalledWith({
      model: 'saved/model',
      thinking_level: 'high',
      timezone: 'Europe/Berlin',
    }),
  );
  await screen.findByText('Project defaults saved');
  fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: '' } });
  fireEvent.click(screen.getByRole('link', { name: 'Secrets' }));
  await screen.findByText('service.apiKey');
  fireEvent.click(screen.getByRole('link', { name: 'Settings' }));

  expect(
    ((await screen.findByRole('combobox', { name: 'Model' })) as HTMLSelectElement).value,
  ).toBe('');
  expect(screen.getByText('Recovered your unsaved settings draft.')).toBeTruthy();
});

it('saves the labelled timezone and exposes server validation without losing the input', async () => {
  vi.mocked(api.saveSettings).mockRejectedValueOnce(
    new ApiError('timezone: must be a valid IANA timezone', 422, {
      timezone: ['must be a valid IANA timezone'],
    }),
  );
  mount('/settings');

  const timezone = await screen.findByRole('combobox', { name: 'Timezone' });

  expect((timezone as HTMLInputElement).value).toBe('Europe/Berlin');
  expect(timezone.getAttribute('placeholder')).toBe('Europe/Berlin');
  expect(screen.getByText(/Used to schedule automations/)).toBeTruthy();
  expect(screen.getByText(/Higher levels can take longer/)).toBeTruthy();

  fireEvent.change(timezone, { target: { value: 'Invalid/Timezone' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save defaults' }));
  await screen.findByText('must be a valid IANA timezone');

  expect(timezone.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(timezone);
  expect((timezone as HTMLInputElement).value).toBe('Invalid/Timezone');

  fireEvent.change(timezone, { target: { value: 'America/New_York' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save defaults' }));
  await screen.findByText('Project defaults saved');

  expect(api.saveSettings).toHaveBeenLastCalledWith({
    model: 'saved/model',
    thinking_level: 'off',
    timezone: 'America/New_York',
  });
});

it('lists secret metadata in UTC with a masked entry form and confirms deletion', async () => {
  mount('/settings?section=secrets');

  const deletion = await screen.findByRole('button', { name: 'Delete service.apiKey' });

  expect(screen.getByText(/16 Jun 2026, 12:00 UTC/)).toBeTruthy();
  expect(screen.getByLabelText('Secret value').getAttribute('type')).toBe('password');
  expect(screen.queryByText(/Stored in the server’s native OS credential service/)).toBeNull();
  expect(
    screen.queryByText(/Authenticated active bots can retrieve named secrets as plaintext/),
  ).toBeNull();
  expect(screen.queryByText(/Save and delete secrets in the server/)).toBeNull();
  expect(screen.queryByText(/Use the exact name, up to 255 characters/)).toBeNull();

  fireEvent.click(deletion);

  expect(api.deleteSecret).not.toHaveBeenCalled();

  vi.mocked(api.secrets).mockResolvedValue({ configured: true, secrets: [] });
  fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
  await screen.findByText('No secrets saved yet.');

  expect(api.putSecret).not.toHaveBeenCalled();
});

it('does not offer secret entry while storage is unconfigured', async () => {
  vi.mocked(api.secrets).mockResolvedValue({ configured: false, secrets: [] });
  mount('/settings?section=secrets');
  await screen.findByText(/Secret storage is unavailable/);
  expect(screen.getByText(/Enable and unlock a persistent OS credential service/)).toBeTruthy();
  expect(screen.getByText(/including on headless servers/)).toBeTruthy();
  expect(screen.queryByText(/MATATO_PI_SECRETS_KEY/)).toBeNull();
  expect(screen.queryByLabelText('Secret value')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save secret' })).toBeNull();
});

it.each(['/agents/new', '/agents/1/edit'])(
  'collapses optional avatar and model overrides on %s',
  async (path) => {
    mount(path);

    await screen.findByLabelText('Name');
    const disclosure = document.querySelector('details:has(#agent-avatar)') as HTMLDetailsElement;
    expect(disclosure.open).toBe(false);
    expect(screen.getByText(/Choose a name that identifies/)).toBeTruthy();
    expect(screen.getByText(/Ask for dates and budget/)).toBeTruthy();
    const summary = disclosure.querySelector('summary')!;
    expect(summary.classList.contains('min-h-11')).toBe(true);
    expect(summary.classList.contains('py-3')).toBe(true);
    fireEvent.click(summary);
    expect(disclosure.open).toBe(true);
    expect(screen.getByLabelText('Thinking level')).toBeTruthy();
  },
);

it('keeps validation failures visible without navigating away from an agent form', async () => {
  vi.mocked(api.saveAgent).mockRejectedValueOnce(
    new ApiError('name: has already been taken', 422, { name: ['has already been taken'] }),
  );
  mount('/agents/new');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Existing' } });
  fireEvent.change(screen.getByLabelText('Instructions'), {
    target: { value: 'Careful instructions' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save bot' }));
  await screen.findByText('name: has already been taken');

  expect(document.getElementById('agent-name')?.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(screen.getByLabelText('Name'));
  expect(screen.getByText('has already been taken')).toBeTruthy();
  expect((screen.getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe(
    'Careful instructions',
  );
  expect(api.saveAgent).toHaveBeenCalledWith(
    {
      name: 'Existing',
      instructions: 'Careful instructions',
      avatar_ref: null,
      model: null,
      thinking_level: null,
    },
    undefined,
  );
});

it('opens the agent’s canonical conversation immediately after saving', async () => {
  mount('/agents/new');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Support Agent' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save bot' }));
  await screen.findByRole('textbox', { name: 'Message' });

  expect(api.createSession).toHaveBeenCalledExactlyOnceWith(agent.id);
  expect(socketReads.snapshot).toHaveBeenCalledWith('chat', expect.any(AbortSignal));
  expect(screen.queryByRole('button', { name: 'New conversation' })).toBeNull();
});

it('retries conversation lookup without creating the saved agent again', async () => {
  vi.mocked(api.createSession).mockRejectedValueOnce(new Error('Conversation unavailable'));
  mount('/agents/new');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Support Agent' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save bot' }));
  await screen.findByText('Conversation unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry conversation' }));
  await screen.findByRole('textbox', { name: 'Message' });

  expect(api.saveAgent).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.createSession).mock.calls).toEqual([[agent.id], [agent.id]]);
});

it.each(['telegram', 'discord'] as const)(
  'edits %s with only the allow list and saved token, ignoring legacy targets',
  async (provider) => {
    const destination = provider === 'discord' ? '987654' : '-1234';
    const connection: Connection = {
      id: 3,
      provider,
      state: 'connected',
      allowed_sender_ids: ['123'],
      allowed_destination_ids: [destination],
      credentials_configured: true,
    };

    vi.mocked(api.connections).mockResolvedValue({ connections: [connection] });
    vi.spyOn(api, 'saveConnection').mockResolvedValue({ connection });
    mount(`/settings/channels?integration=${provider}`);

    await screen.findByLabelText(/Allow list/);

    expect(screen.queryByLabelText('Target chat ID')).toBeNull();

    expect(screen.queryByLabelText('Target channel ID')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
    await waitFor(() =>
      expect(api.saveConnection).toHaveBeenCalledExactlyOnceWith(
        {
          provider,
          allowed_sender_ids: ['123'],
        },
        3,
      ),
    );

    expect(api.saveAgent).not.toHaveBeenCalled();
    expect(api.connect).not.toHaveBeenCalled();
  },
);

it('connects Discord with only a token and allow list', async () => {
  vi.spyOn(api, 'saveConnection').mockResolvedValue({
    connection: {
      id: 3,
      provider: 'discord',
      state: 'connected',
      allowed_sender_ids: ['123'],
      allowed_destination_ids: [],
    },
  });
  mount('/settings/channels?integration=discord');

  fireEvent.change(await screen.findByLabelText(/Bot token/), {
    target: { value: 'private-token' },
  });
  fireEvent.change(screen.getByLabelText(/Allow list/), { target: { value: '123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
  await screen.findByText('Integration connected.');

  expect(api.saveConnection).toHaveBeenCalledExactlyOnceWith(
    { provider: 'discord', bot_token: 'private-token', allowed_sender_ids: ['123'] },
    undefined,
  );
});

it('deduplicates exact channel senders and never echoes credentials after a failed connect', async () => {
  const connection: Connection = {
    id: 3,
    provider: 'telegram',
    allowed_sender_ids: ['123', '456'],
    allowed_destination_ids: ['-1234'],
    state: 'disconnected',
  };

  vi.spyOn(api, 'saveConnection').mockResolvedValue({ connection });
  vi.mocked(api.connect).mockRejectedValue(new Error('Provider unavailable. Try again.'));
  mount('/settings/channels');
  fireEvent.change(await screen.findByLabelText(/Bot token/), {
    target: { value: 'private-token' },
  });
  fireEvent.change(screen.getByLabelText(/Allow list/), { target: { value: '123, 456\n123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
  await screen.findByText('Provider unavailable. Try again.');

  expect(api.saveConnection).toHaveBeenCalledWith(
    {
      provider: 'telegram',
      bot_token: 'private-token',
      allowed_sender_ids: ['123', '456'],
    },
    undefined,
  );
  expect((screen.getByLabelText(/Bot token/) as HTMLInputElement).value).toBe('');

  fireEvent.click(screen.getByRole('link', { name: 'Discord' }));

  await waitFor(() =>
    expect((screen.getByLabelText(/Allow list/) as HTMLTextAreaElement).value).toBe(''),
  );
});

it.each([
  ['telegram', '*'],
  ['telegram', ''],
  ['discord', '*'],
  ['discord', ''],
])('rejects invalid %s allow list %j without sending tokens', async (provider, allowList) => {
  vi.spyOn(api, 'saveConnection').mockRejectedValue(new Error('Should not be called'));
  mount(`/settings/channels?integration=${provider}`);
  fireEvent.change(await screen.findByLabelText(/Bot token/), {
    target: { value: 'private-token' },
  });
  fireEvent.change(screen.getByLabelText(/Allow list/), { target: { value: allowList } });
  fireEvent.submit(document.getElementById('channel-connection-form')!);
  await screen.findByText('Enter at least one exact user ID. Wildcards are not allowed.');

  expect(api.saveConnection).not.toHaveBeenCalled();
  expect((screen.getByLabelText(/Bot token/) as HTMLInputElement).value).toBe('private-token');
  expect(Object.values(localStorage).join('')).not.toContain('private-token');
});

it('retains a token after an API save error and clears it only after credential save succeeds', async () => {
  const connection: Connection = {
    id: 3,
    provider: 'telegram',
    state: 'connected',
    allowed_sender_ids: ['123'],
    allowed_destination_ids: [],
    credentials_configured: true,
  };
  vi.spyOn(api, 'saveConnection')
    .mockRejectedValueOnce(new Error('Save unavailable'))
    .mockResolvedValueOnce({ connection });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  mount('/settings/channels');
  const token = await screen.findByLabelText(/Bot token/);
  fireEvent.change(token, { target: { value: 'private-token' } });
  fireEvent.change(screen.getByLabelText(/Allow list/), { target: { value: '123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
  await screen.findByText('Save unavailable');
  expect((token as HTMLInputElement).value).toBe('private-token');
  expect(Object.values(localStorage).join('')).not.toContain('private-token');
  fireEvent.click(screen.getByRole('link', { name: 'Discord' }));
  expect(confirm).toHaveBeenCalledOnce();
  expect((token as HTMLInputElement).value).toBe('private-token');
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
  await screen.findByText('Integration connected.');
  expect((token as HTMLInputElement).value).toBe('');
  fireEvent.click(screen.getByRole('link', { name: 'Discord' }));
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.getByRole('heading', { name: 'Discord' })).toBeTruthy();
});

it('preserves a newer token and allow list while a channel save is pending', async () => {
  const connection: Connection = {
    id: 3,
    provider: 'telegram',
    state: 'connected',
    allowed_sender_ids: ['123'],
    allowed_destination_ids: [],
    credentials_configured: true,
  };
  let finishSave!: (value: { connection: Connection }) => void;
  vi.spyOn(api, 'saveConnection').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishSave = resolve;
      }),
  );
  mount('/settings/channels');
  const token = (await screen.findByLabelText(/Bot token/)) as HTMLInputElement;
  const allowList = screen.getByLabelText(/Allow list/) as HTMLTextAreaElement;
  fireEvent.change(token, { target: { value: 'submitted-token' } });
  fireEvent.change(allowList, { target: { value: '123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
  fireEvent.change(token, { target: { value: 'newer-token' } });
  fireEvent.change(allowList, { target: { value: '456' } });
  await act(async () => finishSave({ connection }));
  await screen.findByText('Integration connected.');

  expect(token.value).toBe('newer-token');
  expect(allowList.value).toBe('456');
  const stored = Object.values(localStorage).join('');
  expect(stored).toContain('456');
  expect(stored).not.toContain('submitted-token');
  expect(stored).not.toContain('newer-token');
  expect(api.saveConnection).toHaveBeenCalledExactlyOnceWith(
    { provider: 'telegram', bot_token: 'submitted-token', allowed_sender_ids: ['123'] },
    undefined,
  );
});

it('recovers only the non-secret allow list after leaving a channel form', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  mount('/settings/channels');
  fireEvent.change(await screen.findByLabelText(/Bot token/), {
    target: { value: 'private-token' },
  });
  fireEvent.change(screen.getByLabelText(/Allow list/), { target: { value: '123\n456' } });
  fireEvent.click(screen.getByRole('link', { name: 'Discord' }));
  fireEvent.click(screen.getByRole('link', { name: 'Telegram' }));
  expect((screen.getByLabelText(/Allow list/) as HTMLTextAreaElement).value).toBe('123\n456');
  expect((screen.getByLabelText(/Bot token/) as HTMLInputElement).value).toBe('');
  expect(screen.getByText(/Recovered your unsaved allow list/)).toBeTruthy();
});

it('shows channel storage readiness and provider-specific user ID help', async () => {
  vi.mocked(api.settings).mockResolvedValue({
    configuration: { model: null, thinking_level: 'off', timezone: 'UTC' },
    secrets_configured: false,
  });
  mount('/settings/channels');
  await screen.findByText(/Secret storage is unavailable/);
  expect(screen.getByText(/Enable and unlock a persistent OS credential service/)).toBeTruthy();
  expect(screen.getByText(/including on headless servers/)).toBeTruthy();
  expect(screen.queryByText(/MATATO_PI_SECRETS_KEY/)).toBeNull();
  expect(screen.getByText(/personal_information.user_id/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save and connect' }).hasAttribute('disabled')).toBe(
    true,
  );
  fireEvent.click(screen.getByRole('link', { name: 'Discord' }));
  expect(screen.getByText(/Copy User ID/)).toBeTruthy();
  expect(screen.getByText(/not a server or channel ID/)).toBeTruthy();
});

it('opens collapsed bot overrides for native and API field errors', async () => {
  vi.mocked(api.saveAgent).mockRejectedValueOnce(
    new ApiError('model: unavailable', 422, { model: ['unavailable'] }),
  );
  mount('/agents/new');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Travel planner' } });
  const disclosure = document.querySelector('details:has(#agent-model)') as HTMLDetailsElement;
  expect(disclosure.open).toBe(false);
  fireEvent.invalid(document.getElementById('agent-avatar')!);
  expect(disclosure.open).toBe(true);
  fireEvent.click(disclosure.querySelector('summary')!);
  expect(disclosure.open).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Save bot' }));
  await screen.findByText('model: unavailable');
  expect(disclosure.open).toBe(true);
  expect(screen.getByLabelText('Model').getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(screen.getByLabelText('Model'));
});

it('has no bot Cancel action and recovers an edit draft after leaving via Conversations', async () => {
  const first = mount('/agents/1/edit');
  fireEvent.change(await screen.findByLabelText('Name'), {
    target: { value: 'Keep this name' },
  });
  fireEvent.change(screen.getByLabelText('Instructions'), {
    target: { value: 'Keep these instructions' },
  });
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'Conversations' }));
  await screen.findByRole('textbox', { name: 'Message' });
  first.unmount();
  mount('/agents/1/edit');
  expect(((await screen.findByLabelText('Name')) as HTMLInputElement).value).toBe('Keep this name');
  expect((screen.getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe(
    'Keep these instructions',
  );
  expect(screen.getByText('Recovered your unsaved bot draft.')).toBeTruthy();
  expect(api.saveAgent).not.toHaveBeenCalled();
});

it('recovers a bot draft after leaving the form and clears it after saving', async () => {
  const first = mount('/agents/new');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Travel planner' } });
  fireEvent.change(screen.getByLabelText('Instructions'), {
    target: { value: 'Ask for dates and budget.' },
  });
  first.unmount();
  mount('/agents/new');
  await screen.findByLabelText('Name');
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Travel planner');
  expect(screen.getByText('Recovered your unsaved bot draft.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save bot' }));
  await screen.findByRole('textbox', { name: 'Message' });
  expect(Object.keys(localStorage).filter((key) => key.includes('bot:new'))).toEqual([]);
});
