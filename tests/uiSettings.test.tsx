// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.js';
import { ApiError, api, type Connection } from '../src/ui/api.js';
import { agent, mockWorkspace } from './uiFixtures.js';

beforeEach(() => {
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
  vi.spyOn(api, 'archiveAgent').mockResolvedValue();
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

it('opens desktop-owned Remote settings without adding connection-editing privileges', async () => {
  const openRemote = vi.fn();
  vi.stubGlobal('desktop', { openRemote });
  mount('/settings');
  fireEvent.click(screen.getByRole('button', { name: 'Remote' }));

  expect(openRemote).toHaveBeenCalledOnce();
  expect(screen.queryByRole('textbox', { name: 'Server URL' })).toBeNull();
});

it('hides desktop Remote settings in a normal web browser', () => {
  mount('/settings');

  expect(screen.queryByRole('button', { name: 'Remote' })).toBeNull();
});

it('returns from Channels to Settings without an Agents menu entry', async () => {
  mount('/settings/channels');
  await screen.findByRole('heading', { name: 'Channels' });

  const back = screen.getByRole('link', { name: 'Settings' });

  expect(back.getAttribute('href')).toBe('/settings');
  expect(screen.queryByRole('link', { name: 'Conversations' })).toBeNull();

  fireEvent.click(back);
  await screen.findByRole('button', { name: 'Save defaults' });

  expect(screen.getByRole('navigation', { name: 'Settings' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Agents' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Conversations' }).getAttribute('href')).toBe('/');
});

it('retains an unavailable saved model and discards unsaved defaults across sections', async () => {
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
  ).toBe('saved/model');
});

it('saves the labelled timezone and exposes server validation without losing the input', async () => {
  vi.mocked(api.saveSettings).mockRejectedValueOnce(
    new ApiError('timezone: must be a valid IANA timezone', 422, {
      timezone: ['must be a valid IANA timezone'],
    }),
  );
  mount('/settings');

  const timezone = await screen.findByRole('textbox', { name: 'Timezone' });

  expect((timezone as HTMLInputElement).value).toBe('Europe/Berlin');
  expect(timezone.getAttribute('placeholder')).toBe('Europe/Berlin');
  expect(document.getElementById('configuration-timezone-help')).toBeNull();

  fireEvent.change(timezone, { target: { value: 'Invalid/Timezone' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save defaults' }));
  await screen.findByText('must be a valid IANA timezone');

  expect(timezone.getAttribute('aria-invalid')).toBe('true');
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

it('lists secret metadata in UTC without an entry form and confirms deletion', async () => {
  mount('/settings?section=secrets');

  const deletion = await screen.findByRole('button', { name: 'Delete service.apiKey' });

  expect(screen.getByText(/16 Jun 2026, 12:00 UTC/)).toBeTruthy();
  expect(document.querySelector('#settings-secrets form')).toBeNull();

  fireEvent.click(deletion);

  expect(api.deleteSecret).not.toHaveBeenCalled();

  vi.mocked(api.secrets).mockResolvedValue({ configured: true, secrets: [] });
  fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
  await screen.findByText('No secrets saved yet.');

  expect(api.putSecret).not.toHaveBeenCalled();
});

it.each(['/agents/new', '/agents/1/edit'])(
  'always shows avatar and model overrides on %s',
  async (path) => {
    mount(path);

    const section = await screen.findByRole('region', { name: 'Avatar and model overrides' });

    expect(section.tagName).toBe('SECTION');
    expect(screen.getByRole('textbox', { name: /^Avatar initials/ }).closest('details')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Thinking level' })).toBeTruthy();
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
  fireEvent.click(screen.getByRole('button', { name: 'Save agent' }));
  await screen.findByText('name: has already been taken');

  expect(document.getElementById('agent-name')?.getAttribute('aria-invalid')).toBe('true');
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
  fireEvent.click(screen.getByRole('button', { name: 'Save agent' }));
  await screen.findByRole('textbox', { name: 'Message' });

  expect(api.createSession).toHaveBeenCalledExactlyOnceWith(agent.id);
  expect(api.snapshot).toHaveBeenCalledWith('chat', expect.any(AbortSignal));
  expect(screen.queryByRole('button', { name: 'New conversation' })).toBeNull();
});

it('retries conversation lookup without creating the saved agent again', async () => {
  vi.mocked(api.createSession).mockRejectedValueOnce(new Error('Conversation unavailable'));
  mount('/agents/new');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Support Agent' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save agent' }));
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

  expect(((await screen.findByLabelText(/Allow list/)) as HTMLTextAreaElement).value).toBe('');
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
  expect((screen.getByLabelText(/Bot token/) as HTMLInputElement).value).toBe('');
});
