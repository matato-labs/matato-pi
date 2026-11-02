// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.js';

import { api } from '../src/ui/api.js';

import { groupsApi, type Group, type GroupSnapshot } from '../src/ui/groupsApi.js';

import { groupMentions, readableMentions } from '../src/ui/components/groupMentions.js';

import { agent, mockWorkspace } from './uiFixtures.js';

const group: Group = {
  id: 'review',
  name: 'Review team',
  archived_at: null,
  inserted_at: '2026-07-01T10:00:00Z',
  updated_at: '2026-07-01T10:00:00Z',
  members: [
    { agent_id: 1, name: agent.name, archived_at: null },
    { agent_id: 2, name: 'Other Agent', archived_at: null },
  ],
};

const snapshot = (value: Partial<GroupSnapshot> = {}): GroupSnapshot => ({
  group,
  messages: [],
  jobs: [],
  ...value,
});
const twoMentions = '@[Support Agent](bot:1) @[Other Agent](bot:2) Review this';

beforeEach(() => {
  mockWorkspace();
  vi.spyOn(groupsApi, 'list').mockResolvedValue({ groups: [group] });
  vi.spyOn(groupsApi, 'snapshot').mockResolvedValue(snapshot());
  vi.spyOn(groupsApi, 'create').mockResolvedValue({ group });
  vi.spyOn(groupsApi, 'send').mockResolvedValue({ message_id: 'message' });
  vi.spyOn(groupsApi, 'archive').mockResolvedValue({
    group: { ...group, archived_at: '2026-07-01T12:00:00Z' },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mount(path = '/groups/review') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

async function composer() {
  return screen.findByRole('textbox', { name: 'Group message' });
}

async function send(text = twoMentions) {
  fireEvent.change(await composer(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send group message' }));
}

it('creates a named group with two active bot IDs, then opens it without a direct conversation', async () => {
  vi.mocked(api.agents).mockResolvedValue({
    agents: [
      agent,
      { ...agent, id: 2, name: 'Other Agent' },
      { ...agent, id: 3, name: 'Archived bot', archived_at: 'yesterday' },
    ],
  });
  mount('/groups/new');
  await screen.findByRole('checkbox', { name: 'Other Agent' });
  expect(screen.queryByRole('checkbox', { name: 'Archived bot' })).toBeNull();

  expect((screen.getByRole('textbox', { name: 'Group name' }) as HTMLInputElement).maxLength).toBe(
    120,
  );
  fireEvent.change(screen.getByRole('textbox', { name: 'Group name' }), {
    target: { value: 'Review team' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create group' }));
  expect(await screen.findByRole('alert')).toHaveProperty(
    'textContent',
    'Enter a group name and choose at least two active bots.',
  );
  expect(groupsApi.create).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Support Agent' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Other Agent' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create group' }));
  await composer();
  expect(groupsApi.create).toHaveBeenCalledExactlyOnceWith('Review team', [1, 2]);
  expect(api.createSession).not.toHaveBeenCalled();
  expect(screen.getByRole('navigation', { name: 'Groups' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open group Review team' }).getAttribute('href')).toBe(
    '/groups/review',
  );
  expect(screen.getByText(/Groups reuse each bot’s existing conversation memory/)).toBeTruthy();
});

it('escapes token syntax in bot names so choosing one bot cannot inject another recipient', async () => {
  const name = 'Planner \\ ](bot:2) @[X';
  const member = { ...group.members[0]!, name };
  vi.mocked(groupsApi.snapshot).mockResolvedValue(
    snapshot({ group: { ...group, members: [member, group.members[1]!] } }),
  );
  mount();
  const input = await composer();
  fireEvent.change(input, { target: { value: '@' } });
  fireEvent.click(screen.getByRole('option', { name }));
  const draft = (input as HTMLTextAreaElement).value;
  expect(groupMentions(draft).map((mention) => ({ name: mention.name, id: mention.id }))).toEqual([
    { name, id: 1 },
  ]);
  expect(readableMentions(draft)).toBe(`@${name} `);
  expect(screen.getAllByRole('button', { name: /Remove mention for/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Send group message' }));
  await waitFor(() =>
    expect(groupsApi.send).toHaveBeenCalledWith(
      'review',
      expect.objectContaining({ recipient_ids: [1] }),
    ),
  );
});

it('shows group navigation with no bots or direct conversation selected', async () => {
  vi.mocked(api.agents).mockResolvedValue({ agents: [] });
  mount('/groups');
  expect(await screen.findByRole('link', { name: 'Open group Review team' })).toBeTruthy();
  expect(api.createSession).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('link', { name: 'Open group Review team' }));
  await composer();
});

it('sends both immutable IDs and keeps two labeled final replies and recipient states visible', async () => {
  const time = group.inserted_at;
  vi.mocked(groupsApi.snapshot).mockResolvedValue(
    snapshot({
      messages: [
        {
          id: 'm',
          group_id: group.id,
          sequence: 1,
          role: 'user',
          agent_id: null,
          author_name: 'You',
          text: twoMentions,
          reply_to_id: null,
          inserted_at: time,
        },
        {
          id: 'a',
          group_id: group.id,
          sequence: 2,
          role: 'agent',
          agent_id: 1,
          author_name: 'Support Agent',
          text: '**First final reply**',
          reply_to_id: 'm',
          inserted_at: time,
        },
        {
          id: 'b',
          group_id: group.id,
          sequence: 3,
          role: 'agent',
          agent_id: 2,
          author_name: 'Other Agent',
          text: 'Second final reply',
          reply_to_id: 'm',
          inserted_at: time,
        },
      ],
      jobs: [
        {
          id: 'j1',
          message_id: 'm',
          agent_id: 1,
          agent_name: 'Support Agent',
          turn_id: null,
          status: 'completed',
          error: null,
        },
        {
          id: 'j2',
          message_id: 'm',
          agent_id: 2,
          agent_name: 'Other Agent',
          turn_id: null,
          status: 'failed',
          error: 'Provider unavailable',
        },
      ],
    }),
  );
  mount();
  const first = await screen.findByRole('article', { name: 'Message from Support Agent' });
  expect(within(first).getByText('First final reply')).toBeTruthy();
  expect(
    within(screen.getByRole('article', { name: 'Message from Other Agent' })).getByText(
      'Second final reply',
    ),
  ).toBeTruthy();
  expect(screen.getByText('Support Agent: completed')).toBeTruthy();
  expect(screen.getByText('Other Agent: failed')).toBeTruthy();
  expect(screen.getByText('Provider unavailable')).toBeTruthy();
  expect(groupsApi.send).not.toHaveBeenCalled();

  await send();
  await waitFor(() =>
    expect(groupsApi.send).toHaveBeenCalledWith('review', {
      message: twoMentions,
      recipient_ids: [1, 2],
      request_key: expect.any(String),
    }),
  );
  await waitFor(() =>
    expect(
      (screen.getByRole('textbox', { name: 'Group message' }) as HTMLTextAreaElement).value,
    ).toBe(''),
  );
  expect(screen.getByText('First final reply')).toBeTruthy();
  expect(screen.getByText('Second final reply')).toBeTruthy();
});

it('removes routing IDs when mention tags are deleted, including direct text edits', async () => {
  mount();
  const input = await composer();
  fireEvent.change(input, { target: { value: twoMentions } });
  fireEvent.click(screen.getByRole('button', { name: 'Remove mention for Support Agent' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send group message' }));
  await waitFor(() =>
    expect(groupsApi.send).toHaveBeenCalledWith(
      'review',
      expect.objectContaining({ recipient_ids: [2] }),
    ),
  );
  await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));

  fireEvent.change(input, { target: { value: twoMentions } });
  fireEvent.change(input, { target: { value: '@[Support Agent](bot:1) Review this' } });
  expect(screen.queryByRole('button', { name: 'Remove mention for Other Agent' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Send group message' }));
  await waitFor(() =>
    expect(groupsApi.send).toHaveBeenLastCalledWith(
      'review',
      expect.objectContaining({ recipient_ids: [1] }),
    ),
  );
});

it('selects spaced names with arrows and Enter, dismisses with Escape, and never sends during IME composition', async () => {
  mount();
  const input = await composer();
  fireEvent.change(input, { target: { value: '@' } });
  expect(screen.getByRole('listbox', { name: 'Mention a bot' })).toBeTruthy();
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(screen.getByRole('option', { name: 'Other Agent' }).getAttribute('aria-selected')).toBe(
    'true',
  );
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  fireEvent.compositionStart(input);
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect((input as HTMLTextAreaElement).value).toBe('@');
  expect(groupsApi.send).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect((input as HTMLTextAreaElement).value).toBe('@[Support Agent](bot:1) ');
  expect(groupsApi.send).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: '@Other Agent' } });
  expect(screen.getByRole('option', { name: 'Other Agent' })).toBeTruthy();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(groupsApi.send).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: twoMentions } });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
  fireEvent.compositionStart(input);
  fireEvent.submit(screen.getByRole('form', { name: 'Group message form' }));
  expect(groupsApi.send).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input);
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(groupsApi.send).toHaveBeenCalledTimes(1));
});

it.each([
  ['Plain text', 'Mention at least one bot'],
  ['@[Support Agent](bot:1) @Ghost', 'Choose each @mention'],
  ['@[Outsider](bot:99)', 'Only active group members'],
])('rejects unroutable draft %s', async (text, error) => {
  mount();
  await send(text);
  expect((await screen.findByRole('alert')).textContent).toContain(error);
  expect(groupsApi.send).not.toHaveBeenCalled();
  expect(((await composer()) as HTMLTextAreaElement).value).toBe(text);
});

it.each(['user@example.com', '@scope/package'])(
  'allows ordinary text %s alongside a valid bot recipient',
  async (text) => {
    mount();
    const draft = `@[Support Agent](bot:1) Review ${text}`;
    await send(draft);
    await waitFor(() =>
      expect(groupsApi.send).toHaveBeenCalledWith(
        'review',
        expect.objectContaining({ message: draft, recipient_ids: [1] }),
      ),
    );
  },
);

it.each(['@', '@scope/', '@[Other Agent](bot:x)', '@[Other Agent](bot:2'])(
  'rejects unresolved or malformed token %s alongside ordinary email/package text',
  async (token) => {
    mount();
    await send(`@[Support Agent](bot:1) user@example.com @scope/package ${token}`);
    expect((await screen.findByRole('alert')).textContent).toContain('Choose each @mention');
    expect(groupsApi.send).not.toHaveBeenCalled();
  },
);

it('excludes archived members from the picker and rejects stale mention IDs', async () => {
  vi.mocked(groupsApi.snapshot).mockResolvedValue(
    snapshot({
      group: {
        ...group,
        members: group.members.map((member) =>
          member.agent_id === 2 ? { ...member, archived_at: 'yesterday' } : member,
        ),
      },
    }),
  );
  mount();
  fireEvent.change(await composer(), { target: { value: '@' } });
  expect(screen.queryByRole('option', { name: 'Other Agent' })).toBeNull();
  await send(twoMentions);
  expect((await screen.findByRole('alert')).textContent).toContain('Only active group members');
  expect(groupsApi.send).not.toHaveBeenCalled();
});

it('retains failed drafts and reuses the request key only for an unchanged retry', async () => {
  vi.mocked(groupsApi.send).mockRejectedValue(new Error('Offline. Retry this message.'));
  mount();
  await send();
  await screen.findByText('Offline. Retry this message.');
  const original = vi.mocked(groupsApi.send).mock.calls[0]![1];
  expect(((await composer()) as HTMLTextAreaElement).value).toBe(twoMentions);
  fireEvent.click(screen.getByRole('button', { name: 'Send group message' }));
  await waitFor(() => expect(groupsApi.send).toHaveBeenCalledTimes(2));
  expect(vi.mocked(groupsApi.send).mock.calls[1]![1]).toEqual(original);
  await screen.findByText('Offline. Retry this message.');

  await send(`${twoMentions} changed`);
  await waitFor(() => expect(groupsApi.send).toHaveBeenCalledTimes(3));
  expect(vi.mocked(groupsApi.send).mock.calls[2]![1].request_key).not.toBe(original.request_key);
  await screen.findByText('Offline. Retry this message.');

  vi.mocked(groupsApi.send).mockResolvedValue({ message_id: 'm' });
  fireEvent.click(screen.getByRole('button', { name: 'Send group message' }));
  await waitFor(() =>
    expect(
      (screen.getByRole('textbox', { name: 'Group message' }) as HTMLTextAreaElement).value,
    ).toBe(''),
  );
  const prior = vi.mocked(groupsApi.send).mock.calls[3]![1];
  await send(`${twoMentions} changed`);
  await waitFor(() => expect(groupsApi.send).toHaveBeenCalledTimes(5));
  expect(vi.mocked(groupsApi.send).mock.calls[4]![1].request_key).not.toBe(prior.request_key);
});

it('archives and restores manually, preserves the draft, and disables sending while archived', async () => {
  let current = group;
  vi.mocked(groupsApi.snapshot).mockImplementation(async () => snapshot({ group: current }));
  vi.mocked(groupsApi.archive).mockImplementation(async (_id, archived) => {
    current = { ...group, archived_at: archived ? '2026-07-01T12:00:00Z' : null };
    return { group: current };
  });
  mount();
  const input = await composer();
  fireEvent.change(input, { target: { value: twoMentions } });
  fireEvent.click(screen.getByRole('button', { name: 'Archive group' }));
  await screen.findByRole('button', { name: 'Restore group' });
  expect((input as HTMLTextAreaElement).disabled).toBe(true);
  expect(
    (screen.getByRole('button', { name: 'Send group message' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.submit(screen.getByRole('form', { name: 'Group message form' }));
  expect(groupsApi.send).not.toHaveBeenCalled();
  expect((input as HTMLTextAreaElement).value).toBe(twoMentions);
  fireEvent.click(screen.getByRole('button', { name: 'Restore group' }));
  await screen.findByRole('button', { name: 'Archive group' });
  expect((input as HTMLTextAreaElement).disabled).toBe(false);
  expect(groupsApi.archive).toHaveBeenNthCalledWith(1, 'review', true);
  expect(groupsApi.archive).toHaveBeenNthCalledWith(2, 'review', false);
});

it('polls snapshots without resetting the draft and ignores late responses after leaving a group', async () => {
  let finish: ((value: GroupSnapshot) => void) | undefined;
  vi.useFakeTimers();
  await act(async () => {
    mount();
  });
  const input = screen.getByRole('textbox', { name: 'Group message' });
  fireEvent.change(input, { target: { value: twoMentions } });
  vi.mocked(groupsApi.snapshot).mockResolvedValueOnce(
    snapshot({ group: { ...group, name: 'Fresh group' } }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(screen.getByRole('heading', { name: 'Fresh group' })).toBeTruthy();
  expect((input as HTMLTextAreaElement).value).toBe(twoMentions);
  vi.mocked(groupsApi.snapshot).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect((input as HTMLTextAreaElement).value).toBe(twoMentions);
  fireEvent.click(screen.getByRole('link', { name: 'Groups' }));
  await act(async () => {
    finish?.(snapshot({ group: { ...group, name: 'Stale group' } }));
  });
  expect(screen.queryByRole('heading', { name: 'Stale group' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'Shared conversations' })).toBeTruthy();
});
