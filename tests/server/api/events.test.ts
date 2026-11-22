import { once } from 'node:events';

import WebSocket from 'ws';

import { snapshot as readSnapshot } from '../../support/bots/fixtures.ts';
import { createConversation, test } from '../../support/fixtures.ts';
import { containsReply } from '../../support/webSocket.ts';

test('HTTP turns stream to WebSocket subscribers and reconnect restores the same history', async ({
  bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'Visit Museum Island.' }] });
  const { session } = await createConversation(bed);
  const events = await bed.events(session.id);
  const initial = await events.waitFor((frame) => frame.type === 'snapshot');
  expect(initial).toMatchObject({ session_id: session.id, view: { messages: [] } });

  const completions = new WebSocket(`${bed.url.replace('http:', 'ws:')}/api/ui/completions`);
  const notice = once(completions, 'message', { signal: AbortSignal.timeout(5000) });
  void notice.catch(() => {});

  try {
    await once(completions, 'open', { signal: AbortSignal.timeout(5000) });
    const response = await bed.request(`/api/ui/sessions/${session.id}/command`, {
      method: 'POST',
      json: { type: 'prompt', message: 'Plan a trip.' },
    });

    expect(response.status).toBe(204);
    const [data, binary] = await notice;
    expect(binary).toBe(false);
    const completed = await readSnapshot(bed, session.id);
    expect(completed.metadata?.unread_turn_ids).toEqual([String(data)]);
  } finally {
    completions.close();
  }

  const answer = await events.waitFor((frame) => containsReply(frame, 'Visit Museum Island.'));
  expect(answer.type).toBe('change');
  expect(answer.sequence).toBeGreaterThan(initial.sequence);
  expect(events.frames.map((frame) => frame.sequence)).toEqual(
    [...new Set(events.frames.map((frame) => frame.sequence))].sort((left, right) => left - right),
  );

  events.close();
  const reconnected = await bed.events(session.id);
  const snapshot = await reconnected.waitFor((frame) => frame.type === 'snapshot');
  expect(containsReply(snapshot, 'Visit Museum Island.')).toBe(true);
  expect(snapshot.sequence).toBeGreaterThanOrEqual(answer.sequence);

  reconnected.socket.send(JSON.stringify({ type: 'history', request_id: 7, before: 2, limit: 1 }));
  const history = await reconnected.waitFor((frame) => frame.type === 'history');
  expect(history).toMatchObject({ request_id: 7, history: { total: 2, start: 1, end: 2 } });
});

test.concurrent('WebSocket reads reject commands malformed binary and oversized payloads without starting Pi', async ({
  bed,
  expect,
}) => {
  // Given a session with no worker, a maximum-size valid read still succeeds.
  const { session } = await createConversation(bed);
  const valid = await bed.events(session.id);
  await valid.waitFor((frame) => frame.type === 'snapshot');
  valid.socket.send(JSON.stringify({ type: 'snapshot' }).padEnd(1024, ' '));
  await expect
    .poll(() => valid.frames.filter((frame) => frame.type === 'snapshot'))
    .toHaveLength(2);
  valid.close();

  // When each fresh connection receives one invalid read, it closes with the contract code.
  const history = { type: 'history', request_id: 1, before: 0, limit: 1 };
  const malformed = [
    { type: 'prompt', message: 'Not an HTTP command.' },
    null,
    [],
    { type: 'snapshot', extra: true },
    { ...history, extra: true },
    { ...history, limit: 0 },
    { ...history, limit: 101 },
    { ...history, before: -1 },
    { ...history, before: 0.5 },
    { ...history, request_id: '1' },
    { ...history, request_id: 9007199254740992 },
  ];
  const requests: Array<{ data: string | Buffer; code: number }> = [
    ...malformed.map((value) => ({ data: JSON.stringify(value), code: 1008 })),
    { data: '{', code: 1008 },
    { data: Buffer.from(JSON.stringify(history)), code: 1008 },
    { data: JSON.stringify({ type: 'snapshot' }).padEnd(1025, ' '), code: 1009 },
  ];
  for (const request of requests) {
    const events = await bed.events(session.id);
    await events.waitFor((frame) => frame.type === 'snapshot');
    const closed = once(events.socket, 'close', { signal: AbortSignal.timeout(5000) });
    events.socket.send(request.data);
    const [code] = await closed;
    expect(code).toBe(request.code);
  }

  // Then a later valid reader still works, and no rejected read became a command.
  const recovered = await bed.events(session.id);
  expect(await recovered.waitFor((frame) => frame.type === 'snapshot')).toMatchObject({
    history: { start: 0, end: 0, total: 0 },
    view: { messages: [] },
  });
  expect(bed.pi.records()).toEqual([]);
});
