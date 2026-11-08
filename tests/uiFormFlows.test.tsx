// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
import { ApiError } from '../src/ui/apiRequest.ts';
import { type Connection } from '../src/ui/apiTypes.ts';
import { AgentForm } from '../src/ui/screens/agents.tsx';
import { agent, mockWorkspace } from './uiFixtures.ts';

const connection: Connection = {
  id: 3,
  provider: 'telegram',
  state: 'connecting',
  allowed_sender_ids: ['123'],
  allowed_destination_ids: [],
  credentials_configured: true,
};

beforeEach(() => {
  localStorage.clear();
  mockWorkspace();
  vi.spyOn(api, 'settings').mockResolvedValue({
    configuration: { model: null, thinking_level: 'off', timezone: 'Europe/Berlin' },
    secrets_configured: true,
  });
  vi.spyOn(api, 'saveSettings').mockResolvedValue();
  vi.spyOn(api, 'connections').mockResolvedValue({ connections: [connection] });
  vi.spyOn(api, 'connect').mockResolvedValue();
  vi.spyOn(api, 'saveConnection').mockResolvedValue({ connection });
  vi.spyOn(api, 'deleteAgent').mockResolvedValue();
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

it('separates device appearance from explicitly saved workspace defaults and offers native timezone suggestions', async () => {
  mount('/settings');
  const timezone = (await screen.findByRole('combobox', { name: 'Timezone' })) as HTMLInputElement;
  expect(screen.getByRole('heading', { name: 'Appearance — this device' })).toBeTruthy();
  expect(screen.getByText('Theme changes save immediately on this device.')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Bot defaults — this workspace' })).toBeTruthy();
  expect(screen.getByText(/Save defaults to apply them to bots in this workspace/)).toBeTruthy();
  const suggestions = document.getElementById(timezone.getAttribute('list')!);
  expect(suggestions?.tagName).toBe('DATALIST');
  expect(suggestions?.querySelector('option[value="Europe/Berlin"]')).toBeTruthy();
  expect(suggestions?.querySelector('option[value="America/New_York"]')).toBeTruthy();
  expect(suggestions?.querySelector('option[value="UTC"]')).toBeTruthy();
  fireEvent.change(timezone, { target: { value: 'Asia/Tokyo' } });
  expect(api.saveSettings).not.toHaveBeenCalled();
  const save = screen.getByRole('button', { name: 'Save defaults' });
  expect(save.getAttribute('type')).toBe('submit');
  fireEvent.click(save);
  await screen.findByText('Project defaults saved');
  expect(api.saveSettings).toHaveBeenCalledWith({
    model: null,
    thinking_level: 'off',
    timezone: 'Asia/Tokyo',
  });
});

it('focuses bot creation without the existing-bot navigation and retains navigation for editing', async () => {
  const create = mount('/agents/new');
  await screen.findByRole('heading', { name: 'Create a bot' });
  expect(screen.queryByRole('navigation', { name: 'Bot settings' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'New bot' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull();
  create.unmount();
  mount('/agents/1/edit');
  await screen.findByRole('navigation', { name: 'Bot settings' });
  const remove = screen.getByRole('button', { name: 'Delete' });
  expect(remove.textContent).toContain('Delete');
  expect(remove.parentElement).toBe(screen.getByRole('button', { name: 'Save bot' }).parentElement);
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull();
  fireEvent.click(remove);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
  expect(api.deleteAgent).not.toHaveBeenCalled();
});

it('locks fields and Delete during a bot save without discarding the draft', async () => {
  let fail!: (error: Error) => void;
  vi.spyOn(api, 'saveAgent').mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  mount('/agents/1/edit');
  const name = await screen.findByLabelText('Name');
  fireEvent.change(name, { target: { value: 'Unsaved bot name' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save bot' }));
  expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(name.matches(':disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'Delete' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByLabelText('Name')).toBe(name);
  await waitFor(() => expect(Object.values(localStorage).join('')).toContain('Unsaved bot name'));
  expect(api.deleteAgent).not.toHaveBeenCalled();
  await act(async () => fail(new Error('Save unavailable')));
  expect(screen.getByText('Save unavailable')).toBeTruthy();
  expect((name as HTMLInputElement).value).toBe('Unsaved bot name');
});

function pendingBotSave() {
  let resolve!: (value: Awaited<ReturnType<typeof api.saveAgent>>) => void;
  let reject!: (error: ApiError) => void;
  const promise = new Promise<Awaited<ReturnType<typeof api.saveAgent>>>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const lockedBotInput = {
  name: 'Pending bot',
  instructions: 'Keep these instructions',
  avatar_ref: 'PB',
  model: 'test/model',
  thinking_level: 'high' as const,
};

async function fillLockedBot(user: ReturnType<typeof userEvent.setup>) {
  const name = await screen.findByLabelText<HTMLInputElement>('Name');
  const instructions = screen.getByLabelText<HTMLTextAreaElement>('Instructions');
  await user.clear(name);
  await user.type(name, lockedBotInput.name);
  await user.clear(instructions);
  await user.type(instructions, lockedBotInput.instructions);
  await user.click(screen.getByText('Avatar and model overrides', { selector: 'summary' }));
  const avatar = screen.getByLabelText<HTMLInputElement>('Avatar initials');
  const model = screen.getByLabelText<HTMLSelectElement>('Model');
  const thinking = screen.getByLabelText<HTMLSelectElement>('Thinking level');
  await user.type(avatar, lockedBotInput.avatar_ref);
  await user.selectOptions(model, lockedBotInput.model);
  await user.selectOptions(thinking, lockedBotInput.thinking_level);
  return { name, instructions, avatar, model, thinking };
}

function expectLockedBot(fields: Awaited<ReturnType<typeof fillLockedBot>>, disabled: boolean) {
  for (const field of Object.values(fields)) expect(field.matches(':disabled')).toBe(disabled);
  expect(Object.values(fields).map((field) => field.value)).toEqual([
    lockedBotInput.name,
    lockedBotInput.instructions,
    lockedBotInput.avatar_ref,
    lockedBotInput.model,
    lockedBotInput.thinking_level,
  ]);
}

it.each(['create', 'edit'] as const)(
  'locks every inline bot %s field until save failure or completion, then allows retry',
  async (mode) => {
    const first = pendingBotSave();
    const retry = pendingBotSave();
    const save = vi
      .spyOn(api, 'saveAgent')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retry.promise);
    const onSaved = vi.fn(() => view.unmount());
    const view = render(
      <MemoryRouter>
        <AgentForm
          profile={mode === 'edit' ? agent : undefined}
          models={[{ provider: 'test', id: 'model', name: 'Test model' }]}
          modelsError=""
          reload={vi.fn()}
          onSaved={onSaved}
          inline
        />
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    const fields = await fillLockedBot(user);
    const submit = screen.getByRole('button', { name: 'Save bot' });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull();
    await user.click(submit);
    expectLockedBot(fields, true);
    await user.type(fields.name, ' changed');
    await user.type(fields.instructions, ' changed');
    await user.type(fields.avatar, 'X');
    await user.selectOptions(fields.model, '');
    await user.selectOptions(fields.thinking, 'off');
    await user.click(submit);
    if (mode === 'edit') {
      const remove = screen.getByRole('button', { name: 'Delete' });
      expect(remove.matches(':disabled')).toBe(true);
      await user.click(remove);
      expect(screen.queryByRole('button', { name: 'Delete bot' })).toBeNull();
    }
    expectLockedBot(fields, true);
    expect(submit.matches(':disabled')).toBe(true);
    expect(save).toHaveBeenCalledExactlyOnceWith(lockedBotInput, mode === 'edit' ? 1 : undefined);
    expect(api.deleteAgent).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();

    await act(async () =>
      first.reject(
        new ApiError('Check bot fields', 422, {
          instructions: ['Instructions need correction'],
          name: ['Name needs correction'],
        }),
      ),
    );
    await screen.findByText('Name needs correction');
    expect(screen.getByText('Check bot fields')).toBeTruthy();
    expectLockedBot(fields, false);
    expect(document.activeElement).toBe(fields.name);
    expect(submit.matches(':disabled')).toBe(false);
    await user.click(submit);
    expectLockedBot(fields, true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenNthCalledWith(2, lockedBotInput, mode === 'edit' ? 1 : undefined);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Name')).toBe(fields.name);
    await act(async () => retry.resolve({ agent: { ...agent, ...lockedBotInput } }));
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(api.deleteAgent).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Name')).toBeNull();
  },
);

it('prevents Disconnect and Revoke from racing a channel save', async () => {
  let finish!: (value: { connection: Connection }) => void;
  vi.mocked(api.saveConnection).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  vi.spyOn(api, 'disconnect').mockResolvedValue();
  vi.spyOn(api, 'revokeConnection').mockResolvedValue();
  mount('/settings/channels');
  await screen.findByLabelText(/Bot token/);
  fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
  const disconnect = screen.getByRole('button', { name: 'Disconnect' });
  const revoke = screen.getByRole('button', { name: 'Revoke integration' });
  expect(disconnect.hasAttribute('disabled')).toBe(true);
  expect(revoke.hasAttribute('disabled')).toBe(true);
  fireEvent.click(disconnect);
  fireEvent.click(revoke);
  expect(api.disconnect).not.toHaveBeenCalled();
  expect(api.revokeConnection).not.toHaveBeenCalled();
  await act(async () => finish({ connection: { ...connection, state: 'connected' } }));
  await screen.findByText('Integration connected.');
});

it.each(['telegram', 'discord'] as const)(
  'explains %s prerequisites and saved credential semantics without provider calls',
  async (provider) => {
    vi.mocked(api.connections).mockResolvedValue({ connections: [{ ...connection, provider }] });
    mount(`/settings/channels?integration=${provider}`);
    await screen.findByLabelText(/Bot token/);
    expect(screen.getByRole('region', { name: 'Setup steps' })).toBeTruthy();
    if (provider === 'telegram') {
      expect(screen.getByText(/Create a bot with @BotFather/)).toBeTruthy();
      expect(screen.getByText(/send the first message/)).toBeTruthy();
    } else {
      expect(screen.getByText(/Discord Developer Portal.*Message Content Intent/)).toBeTruthy();
      expect(screen.getByText(/bot installation or OAuth2 invite URL/)).toBeTruthy();
    }
    expect(screen.getByText(/Saving creates a workspace bot for this channel/)).toBeTruthy();
    expect(
      screen.getByText(/Disconnect stops this connection but retains its saved token/),
    ).toBeTruthy();
    expect(
      screen.getByText(/Revoke integration removes the saved token and connection authority/),
    ).toBeTruthy();
    expect(api.connect).not.toHaveBeenCalled();
    expect(api.saveConnection).not.toHaveBeenCalled();
  },
);

function descriptions(field: HTMLElement) {
  return field
    .getAttribute('aria-describedby')
    ?.split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ');
}

it.each([
  ['telegram', '123\n*'],
  ['telegram', '  ,  '],
  ['discord', '123\n*'],
  ['discord', '  ,  '],
] as const)(
  'associates invalid %s sender IDs (%j) with the retained allow list',
  async (provider, rawIds) => {
    mount(`/settings/channels?integration=${provider}`);
    const token = (await screen.findByLabelText('Bot token')) as HTMLInputElement;
    const allowList = screen.getByLabelText('Allow list') as HTMLTextAreaElement;
    fireEvent.change(token, { target: { value: 'private-retry-token' } });
    fireEvent.change(allowList, { target: { value: rawIds } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));

    const message = 'Enter at least one exact user ID. Wildcards are not allowed.';
    expect(screen.getAllByText(message)).toHaveLength(1);
    expect(allowList.getAttribute('aria-invalid')).toBe('true');
    expect(descriptions(allowList)).toContain(message);
    expect(descriptions(allowList)).toContain('Only listed senders');
    expect(document.activeElement).toBe(allowList);
    expect(allowList.value).toBe(rawIds);
    expect(token.value).toBe('private-retry-token');
    expect(api.saveConnection).not.toHaveBeenCalled();
    expect(api.connect).not.toHaveBeenCalled();

    token.focus();
    fireEvent.change(token, { target: { value: 'corrected-private-token' } });
    expect(document.activeElement).toBe(token);
    fireEvent.change(allowList, { target: { value: '456' } });
    expect(allowList.getAttribute('aria-invalid')).not.toBe('true');
    expect(screen.queryByText(message)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
    await screen.findByText('Integration connected.');
    expect(api.saveConnection).toHaveBeenCalledExactlyOnceWith(
      { provider, bot_token: 'corrected-private-token', allowed_sender_ids: ['456'] },
      provider === 'telegram' ? connection.id : undefined,
    );
    expect(Object.values(localStorage).join('')).not.toContain('private-token');
  },
);

it.each(['telegram', 'discord'] as const)(
  'associates %s server validation with token and sender fields and preserves retry values',
  async (provider) => {
    vi.mocked(api.saveConnection).mockRejectedValueOnce(
      new ApiError('Check the connection fields.', 422, {
        bot_token: ['Token was rejected.'],
        allowed_sender_ids: ['Sender ID was rejected.'],
      }),
    );
    mount(`/settings/channels?integration=${provider}`);
    const token = (await screen.findByLabelText('Bot token')) as HTMLInputElement;
    const allowList = screen.getByLabelText('Allow list') as HTMLTextAreaElement;
    fireEvent.change(token, { target: { value: 'private-server-token' } });
    fireEvent.change(allowList, { target: { value: '456, 789\n456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
    await screen.findByText('Token was rejected.');

    expect(descriptions(token)).toContain('Token was rejected.');
    expect(descriptions(token)).not.toContain('Sender ID was rejected.');
    expect(descriptions(allowList)).toContain('Sender ID was rejected.');
    expect(descriptions(allowList)).not.toContain('Token was rejected.');
    expect(token.getAttribute('aria-invalid')).toBe('true');
    expect(allowList.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(token);
    expect(token.value).toBe('private-server-token');
    expect(allowList.value).toBe('456, 789\n456');
    expect(api.connect).not.toHaveBeenCalled();
    expect(Object.values(localStorage).join('')).not.toContain('private-server-token');

    allowList.focus();
    fireEvent.change(allowList, { target: { value: '789' } });
    expect(document.activeElement).toBe(allowList);
    expect(screen.queryByText('Sender ID was rejected.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
    await screen.findByText('Integration connected.');
    expect(api.saveConnection).toHaveBeenLastCalledWith(
      { provider, bot_token: 'private-server-token', allowed_sender_ids: ['789'] },
      provider === 'telegram' ? connection.id : undefined,
    );
    expect(token.value).toBe('');
    expect(token.getAttribute('aria-invalid')).not.toBe('true');
  },
);

it('refreshes visible channel status without replacing unsaved fields, reports stale data, and retries only the status lookup', async () => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  let view!: ReturnType<typeof mount>;
  await act(async () => {
    view = mount('/settings/channels');
  });
  const token = screen.getByLabelText(/Bot token/) as HTMLInputElement;
  const allowList = screen.getByLabelText(/Allow list/) as HTMLTextAreaElement;
  expect(screen.getByText('Connecting…')).toBeTruthy();
  fireEvent.change(token, { target: { value: 'not-for-storage' } });
  fireEvent.change(allowList, { target: { value: '456' } });
  vi.mocked(api.connections).mockResolvedValue({
    connections: [{ ...connection, state: 'connected' }],
  });
  await act(async () => vi.advanceTimersByTime(5000));
  expect(api.connections).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Connected')).toBeTruthy();
  expect(screen.getByLabelText(/Bot token/)).toBe(token);
  expect(token.value).toBe('not-for-storage');
  expect(allowList.value).toBe('456');
  expect(Object.values(localStorage).join('')).not.toContain('not-for-storage');

  vi.mocked(api.connections).mockRejectedValueOnce(new Error('Status unavailable'));
  await act(async () => vi.advanceTimersByTime(5000));
  expect(screen.getByText(/Status refresh failed. Showing the last known status/)).toBeTruthy();
  expect(screen.getByText('Connected')).toBeTruthy();
  vi.mocked(api.connections).mockResolvedValue({
    connections: [{ ...connection, state: 'disconnected', last_error: 'Gateway stopped' }],
  });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
  expect(screen.getByText('Connection failed — needs attention')).toBeTruthy();
  expect(screen.queryByText(/Status refresh failed/)).toBeNull();
  expect(token.value).toBe('not-for-storage');
  expect(allowList.value).toBe('456');
  expect(api.connect).not.toHaveBeenCalled();
  expect(api.saveConnection).not.toHaveBeenCalled();

  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const calls = vi.mocked(api.connections).mock.calls.length;
  await act(async () => vi.advanceTimersByTime(10000));
  expect(api.connections).toHaveBeenCalledTimes(calls);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  expect(api.connections).toHaveBeenCalledTimes(calls + 1);
  view.unmount();
  await act(async () => vi.advanceTimersByTime(5000));
  expect(api.connections).toHaveBeenCalledTimes(calls + 1);
});
