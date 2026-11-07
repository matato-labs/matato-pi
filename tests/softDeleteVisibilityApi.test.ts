import { appendFileSync, readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { botMessages } from '../src/storage/schema.ts';
import { apiFixture } from './apiFixture.ts';

test('known-ID reads hide cross-bot work but survivor snapshots preserve prior transcript mentions', async () => {
  const f = await apiFixture();
  const sender = f.services.agents.create({ name: 'Sender' });
  const peer = f.services.agents.create({ name: 'Peer' });
  const source = await f.services.sessions.createForAgent(sender.id);
  const target = await f.services.sessions.createForAgent(peer.id);

  await f.services.sessions.stop(target.id);
  appendFileSync(
    target.session_file!,
    JSON.stringify({
      type: 'message',
      id: 'prior-mention',
      parentId: null,
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'Earlier conversation with Sender' }],
      },
    }) + '\n',
  );
  const transcript = readFileSync(target.session_file!);
  const stamp = { inserted_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' };

  f.database.db
    .insert(botMessages)
    .values({
      id: 'request',
      source_session_id: source.id,
      recipient_id: peer.id,
      session_id: target.id,
      generation: 'g',
      message: 'Private request',
      result: 'Private result',
      status: 'completed',
      ...stamp,
    })
    .run();
  const hidden = f.repository.enqueue({
    id: 'hidden',
    session_id: target.id,
    source_key: 'bot-message:request',
    source_kind: 'bot-message',
    input: { message: 'Private request' },
    status: 'completed',
    result: null,
    response: null,
    error: null,
    started_at: null,
    ...stamp,
  });

  f.repository.changeTurn(
    hidden.id,
    { result: { role: 'assistant', content: 'Private result', stopReason: 'stop' } },
    ['completed'],
  );
  await f.services.sessions.open(target.id);
  const context = f.services.sessions.peerContext(target.id);
  const token = f.services.bridge.issue(target.id, peer.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': target.id };

  await f.services.deleteAgent(sender.id);
  expect(f.services.sessions.getTurn(hidden.id)).toBeNull();
  expect(f.services.sessions.bySource(hidden.source_key)).toBeNull();
  const receipt = await f.app.inject({
    method: 'GET',
    url: '/api/internal/bot-messages?id=request',
    headers,
  });

  expect(receipt.statusCode).toBe(200);
  expect(receipt.json()).toEqual({ messages: [] });
  await f.services.sessions.stop(target.id);
  const snapshot = await f.app.inject(`/api/ui/sessions/${target.id}/snapshot`);

  expect(snapshot.statusCode).toBe(200);
  expect(snapshot.json()).toMatchObject({
    metadata: { unread_turn_ids: [] },
    view: {
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Earlier conversation with Sender' }] },
      ],
    },
  });
  expect(readFileSync(target.session_file!)).toEqual(transcript);
  expect((await f.app.inject(`/api/ui/sessions/${source.id}/snapshot`)).statusCode).toBe(404);
  expect(
    f.database.sqlite.prepare('SELECT input,result FROM session_turns WHERE id=?').get(hidden.id),
  ).toEqual({
    input: JSON.stringify(hidden.input),
    result: JSON.stringify({ role: 'assistant', content: 'Private result', stopReason: 'stop' }),
  });
});
