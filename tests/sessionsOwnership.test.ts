import { expect, test, vi } from 'vitest';

import { createSessions } from '../src/domain/sessions/index.ts';
import { sessionFixture } from './sessionsFixture.ts';

test('repeated and concurrent creation returns the bot session without changing history or metadata', async () => {
  const fixture = sessionFixture({ autoStart: false });

  try {
    const agent = fixture.agents.create({ name: 'Durable bot' });
    const initial = fixture.repository.forAgent(agent.id)!;

    expect(initial).toMatchObject({
      name: 'Durable bot',
      source: 'general',
      status: 'idle',
      session_file: null,
    });

    const sessions = await Promise.all(
      Array.from({ length: 12 }, () =>
        fixture.sessions.createForAgent(agent.id, {
          start: false,
          name: 'Ignored',
          source: 'automation',
          id: 'ignoredValue',
        }),
      ),
    );

    expect(sessions.every((session) => session.id === initial.id)).toBe(true);
    expect(fixture.sessions.get(initial.id)).toEqual(initial);

    fixture.sessions.archive(initial.id);

    expect((await fixture.sessions.createForAgent(agent.id, { start: false })).id).toBe(initial.id);
    expect(fixture.sessions.list({ archived: true })).toHaveLength(1);
    expect(fixture.sessions.list()).toHaveLength(1);
    await expect(fixture.sessions.createForAgent(999, { start: false })).rejects.toThrow(
      'Bot session not found',
    );
    expect(fixture.repository.forAgent(999)).toBeNull();
  } finally {
    await fixture.close();
  }
});

test('initial turns use the same durable admission hook as later bot messages', async () => {
  const onTurn = vi.fn();
  const fixture = sessionFixture({ autoStart: false, onTurn });

  try {
    const agent = fixture.agents.create({ name: 'Initial queue' });
    const session = await fixture.sessions.createForAgent(agent.id, {
      start: false,
      turn: {
        sourceKey: 'initial:web',
        sourceKind: 'web',
        input: { message: 'First queued message' },
      },
    });
    const turn = fixture.sessions.bySource('initial:web');

    expect(turn).toMatchObject({ session_id: session.id, status: 'queued' });
    expect(onTurn).toHaveBeenCalledExactlyOnceWith(turn);
    expect(fixture.sessions.snapshot(session.id).view.queue.followUp).toEqual([
      'First queued message',
    ]);
  } finally {
    await fixture.close();
  }
});

test('bot creation owns a session before the sessions service starts and restart reuses it', async () => {
  const fixture = sessionFixture({ autoStart: false });

  try {
    const agent = fixture.agents.create({ name: 'Restart' });
    const original = fixture.repository.forAgent(agent.id)!;

    await fixture.sessions.close();

    const restarted = createSessions({
      repository: fixture.repository,
      transcripts: fixture.transcripts,
      pi: fixture.pi,
      getAgent: (id) => fixture.agents.get(id),
      resolveSettings: () => ({ model: null, thinkingLevel: 'off' }),
      autoStart: false,
    });

    try {
      expect(await restarted.createForAgent(agent.id, { start: false })).toEqual(original);
    } finally {
      await restarted.close();
    }
  } finally {
    await fixture.close();
  }
});

test('an old failed automation does not overwrite the standing session running a web turn', async () => {
  const fixture = sessionFixture();

  try {
    const session = await fixture.sessions.create();
    const run = () =>
      fixture.sessions.runAutomationResult(
        session.agent_id,
        session.id,
        'reject',
        'automation:rejected',
      );

    await expect(run()).rejects.toThrow('rejected');

    const web = fixture.sessions.submitTurn(session.id, 'web:active', 'web', { message: 'wait' });

    await expect.poll(() => fixture.sessions.getTurn(web.id)?.status).toBe('running');
    await expect(run()).rejects.toThrow('rejected');
    expect(fixture.sessions.get(session.id)?.status).toBe('working');
    expect(fixture.sessions.getTurn(web.id)?.status).toBe('running');
    expect(fixture.repository.turns(session.id)).toHaveLength(1);
    const failed = fixture.repository.bySource('automation:rejected')!;

    expect(failed.session_id).not.toBe(session.id);
    expect(fixture.repository.turns(failed.session_id)).toHaveLength(1);
  } finally {
    await fixture.close();
  }
});

test('UI turns and delivered automation results use the standing conversation without sharing run context', async () => {
  const fixture = sessionFixture();

  try {
    const session = await fixture.sessions.create();
    const web = fixture.sessions.submitTurn(session.id, 'web:one', 'web', {
      message: 'done',
    });
    const automation = fixture.sessions.runAutomationResult(
      session.agent_id,
      session.id,
      'done',
      'automation:one',
    );

    expect((await fixture.sessions.waitTurn(web.id)).status).toBe('completed');

    const result = await automation;

    expect(result.session_id).not.toBe(session.id);

    const delivery = fixture.repository.bySource(`automation-result:${result.turn_id}`)!;

    expect((await fixture.sessions.waitTurn(delivery.id)).status).toBe('completed');
    expect(
      await fixture.sessions.runAutomationResult(
        session.agent_id,
        session.id,
        'done',
        'automation:one',
      ),
    ).toEqual(result);
    expect(
      fixture.repository
        .turns(session.id)
        .map((turn) => turn.source_kind)
        .sort(),
    ).toEqual(['automation_result', 'web']);
    expect(fixture.sessions.snapshot(session.id).view.messages).toHaveLength(4);
    expect(fixture.sessions.list()).toHaveLength(2);
  } finally {
    await fixture.close();
  }
});
