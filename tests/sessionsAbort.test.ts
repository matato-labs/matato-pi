import { expect, test } from 'vitest';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { sessionFixture } from './sessionsFixture.ts';

test('durable web follow-ups appear in snapshot and successful abort cancels them despite settled-before-ACK', async () => {
  const fixture = sessionFixture({ scanIntervalMs: 3_600_000 });

  try {
    const session = await fixture.sessions.create();
    const active = fixture.sessions.submitTurn(session.id, 'active', 'web', {
      message: 'wait',
    });

    await expect.poll(() => fixture.sessions.getTurn(active.id)?.status).toBe('running');

    const followUp = fixture.sessions.submitTurn(session.id, 'followUp', 'web', {
      message: 'Restore this follow-up',
    });

    expect(fixture.sessions.snapshot(session.id).view.queue.followUp).toEqual([
      'Restore this follow-up',
    ]);
    expect((await fixture.sessions.command(session.id, { type: 'abort' })).success).toBe(true);
    expect(fixture.sessions.getTurn(followUp.id)?.status).toBe('cancelled');
    expect(fixture.sessions.snapshot(session.id).view.queue.followUp).toEqual([]);

    fixture.sessions.scan();
    await fixture.sessions.command(session.id, { type: 'get_state' });

    expect(
      readFileSync(join(fixture.root, 'prompts.jsonl'), 'utf8').trim().split('\n'),
    ).toHaveLength(1);
  } finally {
    await fixture.close();
  }
});

test('explicitly rejected abort leaves durable web queue intact and visible', async () => {
  const fixture = sessionFixture({ scanIntervalMs: 3_600_000 });
  const start = fixture.pi.start;

  fixture.pi.start = (options) => {
    const runtime = start(options);

    return {
      ...runtime,
      request: async (command) =>
        command.type === 'abort'
          ? { type: 'response', success: false, error: 'Abort rejected' }
          : runtime.request(command),
    };
  };

  try {
    const session = await fixture.sessions.create();
    const active = fixture.sessions.submitTurn(session.id, 'active', 'web', {
      message: 'wait',
    });

    await expect.poll(() => fixture.sessions.getTurn(active.id)?.status).toBe('running');

    const followUp = fixture.sessions.submitTurn(session.id, 'later', 'web', {
      message: 'Still queued',
    });

    expect((await fixture.sessions.command(session.id, { type: 'abort' })).success).toBe(false);
    expect(fixture.sessions.getTurn(followUp.id)?.status).toBe('queued');
    expect(fixture.sessions.snapshot(session.id).view.queue.followUp).toEqual(['Still queued']);
    expect(fixture.sessions.snapshot(session.id).view.error).toBe('Abort rejected');
  } finally {
    await fixture.close();
  }
});

test('abort preserves non-web durable work and dispatches it once its barrier clears', async () => {
  const fixture = sessionFixture({ scanIntervalMs: 3_600_000 });

  try {
    const session = await fixture.sessions.create();
    const active = fixture.sessions.submitTurn(session.id, 'active', 'web', {
      message: 'wait',
    });

    await expect.poll(() => fixture.sessions.getTurn(active.id)?.status).toBe('running');

    const web = fixture.sessions.submitTurn(session.id, 'web', 'web', {
      message: 'restored',
    });
    const channel = fixture.sessions.submitTurn(session.id, 'channel', 'channel', {
      message: 'done',
    });

    await fixture.sessions.command(session.id, { type: 'abort' });

    expect(fixture.sessions.getTurn(web.id)?.status).toBe('cancelled');
    expect((await fixture.sessions.waitTurn(channel.id)).status).toBe('completed');
    expect(
      readFileSync(join(fixture.root, 'prompts.jsonl'), 'utf8').trim().split('\n'),
    ).toHaveLength(2);
  } finally {
    await fixture.close();
  }
});
