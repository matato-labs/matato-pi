import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { hydrate, newView, tokenUsage } from '../src/domain/sessions/index.ts';
import type { Message } from '../src/domain/sessions/index.ts';
import { needsSessionRotation } from '../src/domain/sessions/tokenUsage.ts';

import { rotationPi } from './sessionRotationFixture.ts';
import { sessionFixture } from './sessionsFixture.ts';

test('token tracking separates cumulative usage from current context and includes cached input', () => {
  const messages: Array<Message> = [
    { role: 'assistant', usage: { input: 100, output: 20, cacheRead: 200, cacheWrite: 30 } },
    { role: 'assistant', usage: { totalTokens: 400 } },
    { role: 'toolResult', content: 'x'.repeat(100) },
  ];
  const model = { id: 'test', provider: 'fixture', contextWindow: 1000 };
  const usage = tokenUsage(messages, model);

  expect(usage).toEqual({
    total_tokens: 750,
    context_tokens: 502,
    context_limit: 1000,
    rotation_limit: 800,
  });
  expect(needsSessionRotation(hydrate(newView(), messages, { model }), 'x'.repeat(298))).toBe(true);
  expect(needsSessionRotation(hydrate(newView(), messages, { model }), 'small')).toBe(false);
  expect(
    tokenUsage([{ role: 'assistant', usage: { totalTokens: -10, input: Number.NaN } }], null)
      .total_tokens,
  ).toBe(0);
});

test('rotation preserves old transcript, bot identity and queued inputs; restart restores usage', async () => {
  const fake = rotationPi();
  const fixture = sessionFixture({ pi: fake.pi });

  try {
    const session = await fixture.sessions.create();
    const submit = (key: string) =>
      fixture.sessions.submitTurn(session.id, key, 'web', { message: key });
    const first = submit('first');

    expect((await fixture.sessions.waitTurn(first.id)).status).toBe('completed');
    const second = submit('second');
    expect((await fixture.sessions.waitTurn(second.id)).status).toBe('completed');
    expect(fake.starts).toHaveLength(1);
    expect(fixture.sessions.snapshot(session.id).view.token_usage).toMatchObject({
      total_tokens: 1000,
      context_tokens: 500,
    });

    fake.setUsage(850);
    const third = submit('third');
    await fixture.sessions.waitTurn(third.id);
    await fixture.sessions.stop(session.id);
    await fixture.sessions.open(session.id);
    expect(fixture.sessions.snapshot(session.id).view.token_usage).toMatchObject({
      total_tokens: 1850,
      context_tokens: 850,
    });

    const oldFile = fixture.sessions.get(session.id)!.session_file!;
    const oldTranscript = readFileSync(oldFile, 'utf8');
    const next = submit('next');
    const queued = submit('queued');
    expect((await fixture.sessions.waitTurn(next.id)).status).toBe('completed');
    expect((await fixture.sessions.waitTurn(queued.id)).status).toBe('completed');

    const current = fixture.repository.forAgent(session.agent_id)!;
    expect(current.id).toBe(session.id);
    expect(current.pi_session_id).not.toBe(session.pi_session_id);
    expect(current.session_file).not.toBe(oldFile);
    expect(readFileSync(oldFile, 'utf8')).toBe(oldTranscript);
    const history = fixture.repository.list().filter((item) => item.source === 'history');
    expect(history).toHaveLength(2);
    expect(history[0]?.archived_at).not.toBeNull();
    expect(history.some((item) => item.session_file === oldFile)).toBe(true);
    expect(fixture.sessions.snapshot(session.id).view.token_usage?.total_tokens).toBe(850);
    expect(fixture.sessions.getTurn(next.id)?.session_id).toBe(session.id);
  } finally {
    await fixture.close();
  }
});

test('an already rejected context rotates even when the model window is unavailable', async () => {
  const fake = rotationPi();
  fake.setContextWindow(undefined);
  fake.setError('Your input exceeds the context window of this model.');
  const fixture = sessionFixture({ pi: fake.pi });

  try {
    const session = await fixture.sessions.create();
    const failed = fixture.sessions.submitTurn(session.id, 'failed-context', 'web', {
      message: 'first',
    });
    expect((await fixture.sessions.waitTurn(failed.id)).status).toBe('failed');
    const oldFile = fixture.sessions.get(session.id)!.session_file;
    fake.setError(undefined);
    const next = fixture.sessions.submitTurn(session.id, 'recovered-context', 'web', {
      message: 'next',
    });
    expect((await fixture.sessions.waitTurn(next.id)).status).toBe('completed');
    expect(fixture.sessions.get(session.id)?.session_file).not.toBe(oldFile);
    expect(fake.starts).toHaveLength(2);
  } finally {
    await fixture.close();
  }
});

test('an unconfirmed runtime stop does not replace or lose the transcript', async () => {
  const fake = rotationPi();
  fake.setUsage(850);
  const fixture = sessionFixture({ pi: fake.pi });

  try {
    const session = await fixture.sessions.create();
    const first = fixture.sessions.submitTurn(session.id, 'before-stop', 'web', {
      message: 'first',
    });
    await fixture.sessions.waitTurn(first.id);
    fake.setStopFailure(true);
    const next = fixture.sessions.submitTurn(session.id, 'failed-stop', 'web', { message: 'next' });
    expect((await fixture.sessions.waitTurn(next.id)).error).toBe('Shutdown unconfirmed');
    expect(fixture.sessions.get(session.id)?.session_file).toBe(session.session_file);
    expect(fixture.repository.list()).toHaveLength(1);
    expect(fake.starts).toHaveLength(1);
  } finally {
    fake.setStopFailure(false);
    await fixture.close();
  }
});
