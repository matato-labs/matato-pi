import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { JsonObject } from '../../../src/domain/sessions/types.ts';
import type { Model, SessionPage, SessionRecord, Snapshot } from '../../../src/shared/apiTypes.ts';
import {
  confirmTurn,
  holdForConfirmation,
  promptsFor,
  snapshot,
  submitPrompt,
} from '../../support/bots/fixtures.ts';
import { createConversation, test } from '../../support/fixtures.ts';
import { readAnswers, unreadAgents, webPrompt } from '../../support/sessions/fixtures.ts';

test('HTTP and WebSocket snapshots retain user and agent message dates', async ({
  bed,
  expect,
}) => {
  const messages = [
    { role: 'user', content: 'Hello', timestamp: 1767604020000 },
    { role: 'assistant', content: 'Hi', timestamp: 1767604080000 },
  ];
  bed.pi.configure({ responses: { get_messages: { success: true, data: { messages } } } });
  const { session } = await createConversation(bed);

  expect(
    (await bed.request(`/api/ui/sessions/${session.id}/open`, { method: 'POST' })).status,
  ).toBe(204);

  expect((await snapshot(bed, session.id)).view.messages).toEqual(messages);
  const events = await bed.events(session.id);
  try {
    expect(await events.waitFor((frame) => frame.type === 'snapshot')).toMatchObject({
      view: { messages },
    });
  } finally {
    events.close();
  }
});

// Exercise real HTTP, services, SQLite, transcripts, and the Pi subprocess protocol.
test('a conversation completes a turn and retains its history after a backend restart', async ({
  bed,
  expect,
}) => {
  const model = { provider: 'mock', id: 'travel', name: 'Travel model' };
  bed.pi.configure({ models: [model], turns: [{ text: 'Visit Museum Island.' }] });
  const { session } = await createConversation(bed);
  const path = `/api/ui/sessions/${session.id}`;
  expect((await bed.json<{ models: Array<Model> }>('/api/ui/models')).models).toEqual([model]);

  const response = await bed.request(`${path}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 'Plan a Berlin weekend.' },
  });

  expect(response.status).toBe(204);
  await expect
    .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.status)
    .toBe('settled');
  const completed = await bed.json<Snapshot>(`${path}/snapshot`);
  expect(completed.view.messages).toHaveLength(2);
  expect(completed.view.messages[1]).toMatchObject({
    role: 'assistant',
    content: [{ type: 'text', text: 'Visit Museum Island.' }],
  });
  expect(completed.view.queue).toEqual({ steering: [], followUp: [] });
  expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toEqual([
    expect.objectContaining({ message: expect.stringContaining('Plan a Berlin weekend.') }),
  ]);

  await bed.restart();

  const restored = await bed.json<Snapshot>(`${path}/snapshot`);
  expect(restored.view.messages).toEqual(completed.view.messages);
  expect(bed.pi.records().filter((record) => record.type === 'start')).toHaveLength(2);

  const discoveryGate = join(bed.root, 'resume-discovery');
  const discoveries = bed.pi.commands().filter((command) => command.type === 'get_state').length;
  bed.pi.configure({ discoveryGate, turns: [{ text: 'Walk in Tiergarten.' }] });
  const resumed = bed.request(`${path}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 'What else can we do?' },
  });

  try {
    await expect
      .poll(() => bed.pi.commands().filter((command) => command.type === 'get_state').length)
      .toBe(discoveries + 1);
    const starting = await bed.json<Snapshot>(`${path}/snapshot`);
    expect(starting.view.status).toBe('starting');
    expect(starting.view.messages).toEqual(completed.view.messages);
    const events = await bed.events(session.id);
    try {
      expect(await events.waitFor((frame) => frame.type === 'snapshot')).toMatchObject({
        view: { status: 'starting', messages: completed.view.messages },
      });
    } finally {
      events.close();
    }
  } finally {
    writeFileSync(discoveryGate, '');
    expect((await resumed).status).toBe(204);
  }
  await expect
    .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.messages)
    .toHaveLength(4);
  const history = await bed.json<Snapshot>(`${path}/snapshot`);
  expect(history.view.messages.slice(0, 2)).toEqual(completed.view.messages);
  expect(history.view.messages[3]).toMatchObject({
    role: 'assistant',
    content: [{ type: 'text', text: 'Walk in Tiergarten.' }],
  });
});

test('rejected prompts restore drafts and rejected aborts retain queued work', async ({
  bed,
  expect,
}) => {
  bed.pi.configure({
    turns: [{ error: 'Model is unavailable.' }, holdForConfirmation(), { text: 'Queued answer.' }],
    responses: {
      set_model: { success: false, error: 'Model selection denied.' },
      abort: { success: false, error: 'Abort denied.' },
    },
  });
  const { session } = await createConversation(bed);
  const path = `/api/ui/sessions/${session.id}`;

  const response = await bed.request(`${path}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 'Plan a trip.' },
  });

  expect(response.status).toBe(204);
  await expect
    .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.error)
    .toBe('Model is unavailable.');
  const { view } = await bed.json<Snapshot>(`${path}/snapshot`);
  expect(view.editor_text).toMatchObject({ text: 'Plan a trip.' });
  expect(view.messages).toEqual([]);

  const rejected = await bed.request(`${path}/command`, {
    method: 'POST',
    json: { type: 'set_model', provider: 'mock', modelId: 'restricted' },
  });
  expect(rejected.status).toBe(422);
  expect(await rejected.json()).toEqual({ error: 'Command rejected' });
  expect((await snapshot(bed, session.id)).metadata?.unread_turn_ids).toEqual([]);

  // Given a new held turn and a queued prompt after the rejected draft.
  await submitPrompt(bed, session.id, 'Hold this work.');
  await expect
    .poll(async () => (await snapshot(bed, session.id)).view.dialog)
    .toMatchObject({ id: 'hold' });
  await submitPrompt(bed, session.id, 'Keep this queued work.');
  const queued = (await snapshot(bed, session.id)).view.queued_turns;
  expect(queued).toHaveLength(1);

  // When Pi refuses the abort, no queued work is cancelled.
  const aborted = await bed.request(`${path}/command`, { method: 'POST', json: { type: 'abort' } });
  expect(aborted.status).toBe(422);
  expect(await aborted.json()).toEqual({ error: 'Command rejected' });
  expect((await snapshot(bed, session.id)).view).toMatchObject({
    error: 'Abort denied.',
    dialog: { id: 'hold' },
    queued_turns: queued,
  });

  // Then confirmation still runs the original queued work exactly once.
  await confirmTurn(bed, session.id);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.messages).toHaveLength(4);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.status).toBe('settled');
  expect(promptsFor(bed, session.id).map((command) => command.message)).toEqual(
    ['Plan a trip.', 'Hold this work.', 'Keep this queued work.'].map(webPrompt),
  );
});

test('aborting a held turn cancels queued web prompts without replaying them after restart', async ({
  bed,
  expect,
}) => {
  bed.pi.configure({ turns: [holdForConfirmation(), { text: 'A fresh answer.' }] });
  const { session } = await createConversation(bed);
  const path = `/api/ui/sessions/${session.id}`;
  await bed.request(`${path}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 'Wait for input.' },
  });
  await expect
    .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.status)
    .toBe('waiting_for_input');
  for (const type of ['follow_up', 'steer'] as const) {
    const queued = await bed.request(`${path}/command`, {
      method: 'POST',
      json: { type, message: `Cancelled ${type}.` },
    });
    expect(queued.status).toBe(204);
  }
  const queued = (await snapshot(bed, session.id)).view.queued_turns!;
  expect(queued).toHaveLength(2);

  const response = await bed.request(`${path}/command`, {
    method: 'POST',
    json: { type: 'abort' },
  });

  expect(response.status).toBe(204);
  await expect
    .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.status)
    .toBe('settled');
  expect(
    (await bed.json<Snapshot>(`${path}/snapshot`)).view.messages.map((message) => message.role),
  ).toEqual(['user']);
  expect(bed.pi.commands().filter((command) => command.type === 'abort')).toHaveLength(1);
  expect((await snapshot(bed, session.id)).view).toMatchObject({
    dialog: null,
    queue: { steering: [], followUp: [] },
    queued_turns: [],
  });
  expect((await snapshot(bed, session.id)).metadata?.unread_turn_ids).toEqual([]);
  for (const turn of queued) {
    const stale = await bed.request(`${path}/queue/${turn.id}`, { method: 'DELETE' });
    expect(stale.status).toBe(409);
  }
  await submitPrompt(bed, session.id, 'Start fresh.');
  await expect.poll(async () => (await snapshot(bed, session.id)).view.messages).toHaveLength(3);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.status).toBe('settled');
  const completed = await snapshot(bed, session.id);
  expect(completed.view.messages).toHaveLength(3);
  expect(promptsFor(bed, session.id).map((command) => command.message)).toEqual(
    ['Wait for input.', 'Start fresh.'].map(webPrompt),
  );

  await bed.restart();
  const restored = await snapshot(bed, session.id);
  expect(restored.view.messages).toEqual(completed.view.messages);
  expect(restored.view.queued_turns).toEqual([]);
  expect(promptsFor(bed, session.id)).toHaveLength(2);
});

test('a Pi process crash becomes a visible conversation failure', async ({ bed, expect }) => {
  bed.pi.configure({ turns: [{ exitCode: 3 }] });
  const { session } = await createConversation(bed);
  const path = `/api/ui/sessions/${session.id}`;
  const events = await bed.events(session.id);
  await events.waitFor((frame) => frame.type === 'snapshot');

  const response = await bed.request(`${path}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 'Plan a trip.' },
  });

  expect(response.status).toBe(204);
  const failed = await events.waitFor(
    (frame) =>
      frame.type === 'change' &&
      frame.change.fields?.error?.includes('Pi exited with status 3') === true,
  );
  expect(failed).toMatchObject({
    change: { fields: { error: expect.stringContaining('Pi exited with status 3') } },
  });
  await expect
    .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.status)
    .toBe('stopped');
  expect((await bed.json<Snapshot>(`${path}/snapshot`)).view.messages).toEqual([]);
});

test('invalid and missing-session commands never start Pi', async ({ bed, expect }) => {
  const { session } = await createConversation(bed);

  const invalid = await bed.request(`/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 42 },
  });
  const missing = await bed.request('/api/ui/sessions/not-found/command', {
    method: 'POST',
    json: { type: 'prompt', message: 'Plan a trip.' },
  });

  expect(invalid.status).toBe(422);
  expect(missing.status).toBe(404);
  expect(bed.pi.records()).toEqual([]);
  const page = await bed.json<SessionPage>('/api/ui/sessions');
  expect(page.sessions).toHaveLength(1);
  expect(page.sessions[0]).toMatchObject({ id: session.id });
  const snapshotPath = `/api/ui/sessions/${session.id}/snapshot`;
  for (const query of [
    'history_limit=0',
    'history_limit=101',
    'history_limit=1.5',
    'history_limit=1e2',
    'history_limit=9007199254740992',
    'before=-1',
    'before=0.5',
    'before=9007199254740992',
    'history_limit=1&before=1',
  ]) {
    expect((await bed.request(`${snapshotPath}?${query}`)).status).toBe(422);
  }
  expect(await bed.json<Snapshot>(`${snapshotPath}?history_limit=100&before=0`)).toMatchObject({
    history: { start: 0, end: 0, total: 0 },
    view: { messages: [] },
  });
  expect((await bed.request('/api/ui/sessions/not-found/snapshot?history_limit=1')).status).toBe(
    404,
  );
  expect(bed.pi.records()).toEqual([]);
});

test('an extension dialog resumes a pending turn through the response API', async ({
  bed,
  expect,
}) => {
  bed.pi.configure({
    turns: [
      {
        hold: true,
        text: 'The booking is confirmed.',
        events: [
          {
            type: 'extension_ui_request',
            id: 'booking',
            method: 'confirm',
            title: 'Confirm booking?',
          },
        ],
      },
    ],
  });
  const { session } = await createConversation(bed);
  const path = `/api/ui/sessions/${session.id}`;
  const submitted = await bed.request(`${path}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 'Book the trip.' },
  });
  expect(submitted.status).toBe(204);
  await expect
    .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.dialog)
    .toMatchObject({ id: 'booking', title: 'Confirm booking?' });

  const response = await bed.request(`${path}/respond`, {
    method: 'POST',
    json: { type: 'extension_ui_response', id: 'booking', confirmed: true },
  });

  expect(response.status).toBe(204);
  await expect
    .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.status)
    .toBe('settled');
  const { view } = await bed.json<Snapshot>(`${path}/snapshot`);
  expect(view.dialog).toBeNull();
  expect(view.messages.at(-1)).toMatchObject({
    role: 'assistant',
    content: [{ type: 'text', text: 'The booking is confirmed.' }],
  });
});

test.concurrent('queued prompts can be removed and edited without cancelling another session or admitted work', async ({
  bed,
  expect,
}) => {
  // Given one held Pi turn and two durable queued prompts.
  const { session } = await createConversation(bed);
  const other = await createConversation(bed, { name: 'Unrelated session' });
  bed.pi.configure({
    sessions: {
      [session.id]: {
        turns: [
          holdForConfirmation('Initial answer.'),
          holdForConfirmation('Kept answer.'),
          { text: 'Edited answer.' },
        ],
      },
    },
  });
  const path = `/api/ui/sessions/${session.id}`;
  await submitPrompt(bed, session.id, 'Hold the initial turn.');
  await expect
    .poll(async () => (await snapshot(bed, session.id)).view.dialog)
    .toMatchObject({ id: 'hold' });
  const events = await bed.events(session.id);
  await events.waitFor((frame) => frame.type === 'snapshot');
  await submitPrompt(bed, session.id, 'Keep next.');
  await submitPrompt(bed, session.id, 'Replace this draft.');
  const before = await snapshot(bed, session.id);
  const queued = before.view.queued_turns!;
  expect(queued.map((turn) => turn.message).sort()).toEqual(['Keep next.', 'Replace this draft.']);
  const kept = queued.find((turn) => turn.message === 'Keep next.')!;
  const removed = queued.find((turn) => turn.message === 'Replace this draft.')!;

  // When a foreign session tries removal, ownership validation preserves the queue.
  const foreign = await bed.request(`/api/ui/sessions/${other.session.id}/queue/${removed.id}`, {
    method: 'DELETE',
  });
  expect(foreign.status).toBe(404);
  expect(await foreign.json()).toEqual({ error: 'Turn not found' });
  expect((await snapshot(bed, session.id)).view.queued_turns).toEqual(queued);
  expect((await bed.request(`${path}/queue/missing`, { method: 'DELETE' })).status).toBe(404);

  // Then cancel-and-resubmit edits only the selected prompt and gives it a new identity.
  expect((await bed.request(`${path}/queue/${removed.id}`, { method: 'DELETE' })).status).toBe(204);
  const cancelled = await events.waitFor(
    (frame) =>
      frame.type === 'change' &&
      frame.sequence > before.sequence &&
      frame.change.fields?.queued_turns?.length === 1,
  );
  expect(cancelled).toMatchObject({
    change: { fields: { queued_turns: [kept], queue: { followUp: ['Keep next.'] } } },
  });
  const stale = await bed.request(`${path}/queue/${removed.id}`, { method: 'DELETE' });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toEqual({ error: 'Turn is no longer queued' });
  await submitPrompt(bed, session.id, 'Edited draft.');
  const edited = (await snapshot(bed, session.id)).view;
  expect(edited.queued_turns).toEqual([kept, { id: expect.any(String), message: 'Edited draft.' }]);
  expect(edited.queued_turns![1].id).not.toBe(removed.id);
  expect(edited.queue).toEqual({ steering: [], followUp: ['Keep next.', 'Edited draft.'] });

  await confirmTurn(bed, session.id);
  await expect
    .poll(async () => {
      const { view } = await snapshot(bed, session.id);
      return [view.messages.length, view.dialog?.id];
    })
    .toEqual([3, 'hold']);
  expect((await bed.request(`${path}/queue/${kept.id}`, { method: 'DELETE' })).status).toBe(409);
  await confirmTurn(bed, session.id);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.messages).toHaveLength(6);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.status).toBe('settled');
  const completed = await snapshot(bed, session.id);
  expect(completed.view.queued_turns).toEqual([]);
  expect(promptsFor(bed, session.id).map((command) => command.message)).toEqual(
    ['Hold the initial turn.', 'Keep next.', 'Edited draft.'].map(webPrompt),
  );
  expect(promptsFor(bed, other.session.id)).toEqual([]);

  await bed.restart();
  expect((await snapshot(bed, session.id)).view.messages).toEqual(completed.view.messages);
  expect((await snapshot(bed, session.id)).view.queued_turns).toEqual([]);
  expect((await bed.request(`${path}/queue/${removed.id}`, { method: 'DELETE' })).status).toBe(409);
});

test.concurrent('only owned completed visible answers become read and acknowledgements persist idempotently', async ({
  bed,
  expect,
}) => {
  // Given a blank completed answer, a visible answer, and another bot's held work.
  const first = await createConversation(bed);
  const second = await createConversation(bed, { name: 'Second reader' });
  bed.pi.configure({
    sessions: {
      [first.session.id]: { turns: [{ text: ' \t\n ' }, { text: 'Visible answer.' }] },
      [second.session.id]: {
        turns: [holdForConfirmation('Held answer.'), { text: 'Queued answer.' }],
      },
    },
  });
  await submitPrompt(bed, first.session.id);
  await expect
    .poll(async () => (await snapshot(bed, first.session.id)).view.messages)
    .toHaveLength(2);
  await expect
    .poll(async () => (await snapshot(bed, first.session.id)).view.status)
    .toBe('settled');
  expect((await snapshot(bed, first.session.id)).metadata?.unread_turn_ids).toEqual([]);
  expect(await unreadAgents(bed)).toEqual([]);
  await submitPrompt(bed, first.session.id, 'Give a visible answer.');
  await expect
    .poll(async () => (await snapshot(bed, first.session.id)).metadata?.unread_turn_ids)
    .toHaveLength(1);
  const firstIds = (await snapshot(bed, first.session.id)).metadata!.unread_turn_ids!;
  await submitPrompt(bed, second.session.id, 'Hold this answer.');
  await expect
    .poll(async () => (await snapshot(bed, second.session.id)).view.dialog)
    .toMatchObject({ id: 'hold' });
  await submitPrompt(bed, second.session.id, 'Answer after confirmation.');
  const pendingId = (await snapshot(bed, second.session.id)).view.queued_turns![0].id;

  // When acknowledgements name a foreign answer or unfinished work, they do not pre-read it.
  expect(
    (await readAnswers(bed, second.session.id, [...firstIds, pendingId, 'missing']))
      .unread_turn_ids,
  ).toEqual([]);
  expect((await readAnswers(bed, first.session.id, [])).unread_turn_ids).toEqual(firstIds);
  await confirmTurn(bed, second.session.id);
  await expect
    .poll(async () => (await snapshot(bed, second.session.id)).metadata?.unread_turn_ids)
    .toHaveLength(2);
  await expect
    .poll(async () => (await snapshot(bed, second.session.id)).view.status)
    .toBe('settled');
  const secondIds = (await snapshot(bed, second.session.id)).metadata!.unread_turn_ids!;
  expect(secondIds).toContain(pendingId);
  expect(await unreadAgents(bed)).toEqual(
    [first.agent.id, second.agent.id].sort((left, right) => left - right),
  );
  const acknowledgedId = secondIds.find((id) => id !== pendingId)!;
  expect(
    (await readAnswers(bed, second.session.id, [acknowledgedId, acknowledgedId, ...firstIds]))
      .unread_turn_ids,
  ).toEqual([pendingId]);
  expect((await readAnswers(bed, first.session.id, firstIds)).unread_turn_ids).toEqual([]);

  // Then restart retains the exact unread set, and repeated reads publish no new sequence.
  await bed.restart();
  expect((await snapshot(bed, first.session.id)).metadata?.unread_turn_ids).toEqual([]);
  const before = await snapshot(bed, second.session.id);
  expect(before.metadata?.unread_turn_ids).toEqual([pendingId]);
  expect(
    (await readAnswers(bed, second.session.id, [acknowledgedId, 'missing'])).unread_turn_ids,
  ).toEqual([pendingId]);
  expect((await snapshot(bed, second.session.id)).sequence).toBe(before.sequence);
  const events = await bed.events(second.session.id);
  const initial = await events.waitFor((frame) => frame.type === 'snapshot');
  expect(
    (await readAnswers(bed, second.session.id, [pendingId, pendingId])).unread_turn_ids,
  ).toEqual([]);
  const acknowledged = await events.waitFor(
    (frame) =>
      (frame.type === 'snapshot' || frame.type === 'change') &&
      frame.sequence > initial.sequence &&
      frame.metadata?.unread_turn_ids?.length === 0,
  );
  expect(acknowledged).toMatchObject({ metadata: { id: second.session.id, unread_turn_ids: [] } });
  const read = await snapshot(bed, second.session.id);
  expect((await readAnswers(bed, second.session.id, [pendingId])).unread_turn_ids).toEqual([]);
  expect((await snapshot(bed, second.session.id)).sequence).toBe(read.sequence);
  expect(await unreadAgents(bed)).toEqual([]);
  const missing = await bed.request('/api/ui/sessions/missing/read', {
    method: 'POST',
    json: { turn_ids: firstIds },
  });
  expect(missing.status).toBe(404);
});

test.concurrent('session rename pin archive and unarchive persist without losing history or bypassing catalog filters', async ({
  bed,
  expect,
}) => {
  // Given two sessions and a completed conversation to preserve.
  const { agent, session } = await createConversation(bed);
  const other = await createConversation(bed, { name: 'Other itinerary' });
  bed.pi.configure({ sessions: { [session.id]: { turns: [{ text: 'Saved itinerary.' }] } } });
  await submitPrompt(bed, session.id);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.messages).toHaveLength(2);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.status).toBe('settled');
  const saved = await snapshot(bed, session.id);
  const path = `/api/ui/sessions/${session.id}`;
  const pinnedAt = '2026-01-02T12:00:00.000Z';
  const archivedAt = '2026-01-03T12:00:00.000Z';

  // When metadata changes, searches use the trimmed name and pins control ordering.
  const renamed = await bed.json<{ session: SessionRecord }>(path, {
    method: 'PATCH',
    json: { name: '  Berlin %_ weekend  ', pinned_at: pinnedAt },
  });
  expect(renamed.session).toMatchObject({
    name: 'Berlin %_ weekend',
    pinned_at: pinnedAt,
    archived_at: null,
  });
  expect((await bed.json<SessionPage>('/api/ui/sessions')).sessions.map((item) => item.id)).toEqual(
    [session.id, other.session.id],
  );
  expect(
    (
      await bed.json<SessionPage>(
        `/api/ui/sessions?agent_id=${agent.id}&search=${encodeURIComponent(' BERLIN %_ ')}`,
      )
    ).sessions,
  ).toEqual([renamed.session]);
  expect(
    (await bed.json<SessionPage>(`/api/ui/sessions?agent_id=${other.agent.id}&search=Berlin`))
      .total,
  ).toBe(0);
  const invalidEdits: Array<JsonObject> = [
    { name: null },
    { name: ' ' },
    { pinned_at: 'invalid' },
    { name: 'Must not commit', archived_at: 'invalid' },
  ];
  for (const json of invalidEdits) {
    expect((await bed.request(path, { method: 'PATCH', json })).status).toBe(422);
    expect((await snapshot(bed, session.id)).metadata).toEqual(renamed.session);
  }
  const archived = await bed.json<{ session: SessionRecord }>(path, {
    method: 'PATCH',
    json: { archived_at: archivedAt },
  });
  expect(archived.session.archived_at).toBe(archivedAt);
  expect((await bed.json<SessionPage>('/api/ui/sessions')).sessions.map((item) => item.id)).toEqual(
    [other.session.id],
  );
  expect(
    (
      await bed.json<SessionPage>(
        `/api/ui/sessions?archived=true&agent_id=${agent.id}&search=weekend`,
      )
    ).sessions,
  ).toEqual([archived.session]);
  expect((await bed.request(path, { method: 'DELETE' })).status).toBe(409);

  // Then restart preserves the archive; unarchive restores only catalog visibility.
  await bed.restart();
  const restored = await snapshot(bed, session.id);
  expect(restored.metadata).toMatchObject({
    name: 'Berlin %_ weekend',
    pinned_at: pinnedAt,
    archived_at: archivedAt,
  });
  expect(restored.view.messages).toEqual(saved.view.messages);
  expect(
    (await bed.json<SessionPage>('/api/ui/sessions?archived=true')).sessions.map((item) => item.id),
  ).toEqual([session.id]);
  const unarchived = await bed.json<{ session: SessionRecord }>(path, {
    method: 'PATCH',
    json: { pinned_at: null, archived_at: null },
  });
  expect(unarchived.session).toMatchObject({
    name: 'Berlin %_ weekend',
    pinned_at: null,
    archived_at: null,
  });
  expect((await bed.json<SessionPage>('/api/ui/sessions?archived=true')).total).toBe(0);
  expect((await bed.json<SessionPage>(`/api/ui/sessions?agent_id=${agent.id}`)).sessions).toEqual([
    unarchived.session,
  ]);
  expect((await snapshot(bed, session.id)).view.messages).toEqual(saved.view.messages);
});

test.concurrent('session catalog pagination has stable fifty-item boundaries and rejects invalid filters', async ({
  bed,
  expect,
}) => {
  // Given more sessions than one catalog page, created only through public APIs.
  const conversations = await Promise.all(
    Array.from({ length: 51 }, (_, index) =>
      createConversation(bed, { name: `Page trip ${index}` }),
    ),
  );
  const pinned = conversations[0].session;
  expect(
    (
      await bed.request(`/api/ui/sessions/${pinned.id}`, {
        method: 'PATCH',
        json: { pinned_at: '2026-01-01T00:00:00.000Z' },
      })
    ).status,
  ).toBe(200);

  // When traversing the boundary, every session appears exactly once.
  const first = await bed.json<SessionPage>('/api/ui/sessions');
  const second = await bed.json<SessionPage>('/api/ui/sessions?page=2');
  const beyond = await bed.json<SessionPage>('/api/ui/sessions?page=3');
  expect(first).toMatchObject({ total: 51, page: 1, page_size: 50 });
  expect(first.sessions).toHaveLength(50);
  expect(first.sessions[0].id).toBe(pinned.id);
  expect(second).toMatchObject({ total: 51, page: 2, page_size: 50 });
  expect(second.sessions).toHaveLength(1);
  expect(beyond).toEqual({ sessions: [], total: 51, page: 3, page_size: 50 });
  expect([...first.sessions, ...second.sessions].map((item) => item.id).sort()).toEqual(
    conversations.map(({ session }) => session.id).sort(),
  );
  expect(await bed.json<SessionPage>('/api/ui/sessions?page=1')).toEqual(first);
  expect(await bed.json<SessionPage>('/api/ui/sessions?search=no-matching-session&page=2')).toEqual(
    { sessions: [], total: 0, page: 2, page_size: 50 },
  );
  expect(await bed.json<SessionPage>('/api/ui/sessions?search=Page%20trip%200&page=2')).toEqual({
    sessions: [],
    total: 1,
    page: 2,
    page_size: 50,
  });

  // Then malformed page and filter inputs fail without launching Pi or changing the catalog.
  for (const query of [
    'page=0',
    'page=-1',
    'page=1.5',
    'page=1e2',
    'page=9007199254740992',
    'agent_id=1.5',
    'agent_id=9007199254740992',
    'archived=maybe',
  ]) {
    expect((await bed.request(`/api/ui/sessions?${query}`)).status).toBe(422);
  }
  expect(await bed.json<SessionPage>('/api/ui/sessions')).toEqual(first);
  expect(bed.pi.records()).toEqual([]);
});
