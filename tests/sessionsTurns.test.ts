import { afterEach, expect, test } from 'vitest';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createSessions, type TurnInput } from '../src/domain/sessions/index.js';
import { sessionFixture } from './sessionsFixture.js';

const fixtures: Array<ReturnType<typeof sessionFixture>> = [];
const fixture = () => {
  const value = sessionFixture();

  fixtures.push(value);

  return value;
};

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((value) => value.close()));
});

test('durable dedup accepts identical images, rejects conflicting sources, preserves uncapped result', async () => {
  const { sessions, root } = fixture();
  const session = await sessions.create();
  const input: TurnInput = {
    message: '',
    images: [{ data: 'YWJj', mimeType: 'image/png' }],
  };
  const first = sessions.submitTurn(session.id, 'dedup', 'test', input);

  expect(sessions.submitTurn(session.id, 'dedup', 'test', input)).toEqual(first);
  expect(() => sessions.submitTurn(session.id, 'dedup', 'test', { message: 'different' })).toThrow(
    'already used',
  );

  const completed = await sessions.waitTurn(first.id);

  expect(completed.status).toBe('completed');
  expect(JSON.stringify(completed.result).length).toBeGreaterThan(50_000);
  expect(JSON.stringify(sessions.snapshot(session.id).view.messages).length).toBeLessThan(25_000);

  const sent = readFileSync(join(root, 'prompts.jsonl'), 'utf8').trim().split('\n');

  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0]!).images[0].type).toBe('image');
});

test('one admitted turn reserves session; cancellation stops runtime before releasing later queued work', async () => {
  const { sessions } = fixture();
  const session = await sessions.create();
  const first = sessions.submitTurn(session.id, 'one', 'test', {
    message: 'wait',
  });

  await expect.poll(() => sessions.getTurn(first.id)?.status).toBe('running');

  const second = sessions.submitTurn(session.id, 'two', 'test', {
    message: 'done',
  });

  expect(sessions.getTurn(second.id)?.status).toBe('queued');
  expect((await sessions.cancelTurn(first.id)).status).toBe('cancelled');
  expect((await sessions.waitTurn(second.id)).status).toBe('completed');
});

test('timeouts and crashes are uncertain and never automatically replayed', async () => {
  const { sessions, root } = fixture();
  const session = await sessions.create();
  const first = sessions.submitTurn(session.id, 'timeout', 'test', {
    message: 'noAck',
  });

  expect((await sessions.waitTurn(first.id)).status).toBe('uncertain');

  const next = sessions.submitTurn(session.id, 'next', 'test', {
    message: 'done',
  });

  sessions.scan();

  expect(sessions.getTurn(next.id)?.status).toBe('queued');
  expect(() => sessions.retryTurn(first.id)).toThrow('Only explicitly rejected');

  await sessions.cancelTurn(first.id);
  await sessions.waitTurn(next.id);

  const crash = sessions.submitTurn(session.id, 'crash', 'test', {
    message: 'crash',
  });

  expect((await sessions.waitTurn(crash.id)).status).toBe('uncertain');
  expect(readFileSync(join(root, 'prompts.jsonl'), 'utf8').trim().split('\n')).toHaveLength(3);
});

test('handled is failed, queued acknowledgement is not completion, explicit rejection alone is retryable', async () => {
  const { sessions } = fixture();
  const session = await sessions.create();
  const handled = sessions.submitTurn(session.id, 'handled', 'test', {
    message: 'handled',
  });

  expect((await sessions.waitTurn(handled.id)).error).toContain('without executing');
  expect(() => sessions.retryTurn(handled.id)).toThrow('Only explicitly rejected');

  const rejected = sessions.submitTurn(session.id, 'rejected', 'web', {
    message: 'reject',
  });

  expect((await sessions.waitTurn(rejected.id)).response?.success).toBe(false);
  expect(sessions.retryTurn(rejected.id).status).toBe('queued');

  await sessions.waitTurn(rejected.id);

  const queued = sessions.submitTurn(session.id, 'ack', 'test', {
    message: 'ackOnly',
  });

  await expect.poll(() => sessions.getTurn(queued.id)?.status).toBe('waiting');
  expect(sessions.getTurn(queued.id)?.result).toBeNull();
});

test('restart recovery marks admitted turns uncertain and queued turns remain fenced', async () => {
  const { sessions, repository, transcripts, pi, agents } = fixture();
  const session = await sessions.create();
  const turn = sessions.submitTurn(session.id, 'recover', 'test', {
    message: 'wait',
  });

  await expect.poll(() => sessions.getTurn(turn.id)?.status).toBe('running');

  await sessions.close();
  repository.changeTurn(turn.id, { status: 'dispatching' });

  const restarted = createSessions({
    repository,
    transcripts,
    pi,
    getAgent: (id) => agents.get(id),
    resolveSettings: () => ({ model: null, thinkingLevel: 'off' }),
  });

  expect(restarted.getTurn(turn.id)?.status).toBe('uncertain');

  const next = restarted.submitTurn(session.id, 'afterRestart', 'test', {
    message: 'done',
  });

  expect(restarted.getTurn(next.id)?.status).toBe('queued');

  await restarted.close();
});

test('validation rejects oversized text, invalid base64, empty turns and too many images', async () => {
  const { sessions } = fixture();
  const session = await sessions.create({ start: false });
  const invalid: Array<TurnInput> = [
    { message: '' },
    { message: 'x'.repeat(100001) },
    { message: 'x', images: [{ data: 'bad!', mimeType: 'image/png' }] },
    {
      message: 'x',
      images: Array.from({ length: 5 }, () => ({
        data: 'YWJj',
        mimeType: 'image/png',
      })),
    },
  ];

  invalid.forEach((input, index) =>
    expect(() => sessions.submitTurn(session.id, `bad:${index}`, 'test', input)).toThrow(),
  );
});
