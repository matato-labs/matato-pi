import { expect, test } from 'vitest';

import { sessionFixture } from './sessionsFixture.ts';

test('all durable queue readers break equal timestamps by turn ID, not insertion order', async () => {
  const fixture = sessionFixture({ autoStart: false });

  try {
    const session = await fixture.sessions.create({ start: false });

    for (const id of ['zTurn', 'aTurn'])
      fixture.repository.enqueue({
        id,
        session_id: session.id,
        source_key: id,
        source_kind: 'web',
        input: { message: id },
        status: 'queued',
        result: null,
        response: null,
        error: null,
        started_at: null,
        inserted_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      });

    expect(fixture.repository.turns().map((turn) => turn.id)).toEqual(['aTurn', 'zTurn']);
    expect(fixture.repository.turns(session.id).map((turn) => turn.id)).toEqual(['aTurn', 'zTurn']);
    expect(fixture.repository.pendingTurns().map((turn) => turn.id)).toEqual(['aTurn', 'zTurn']);
    expect(fixture.repository.pendingTurns(session.id).map((turn) => turn.id)).toEqual([
      'aTurn',
      'zTurn',
    ]);
    expect(fixture.repository.queuedWebMessages(session.id)).toEqual(['aTurn', 'zTurn']);

    const earlier = fixture.repository.getTurn('zTurn')!;

    fixture.repository.enqueue({
      ...earlier,
      id: 'laterTurn',
      source_key: 'laterTurn',
      input: { message: 'laterTurn' },
      inserted_at: '2026-01-01T00:00:00.009Z',
      updated_at: '2026-01-01T00:00:00.009Z',
    });

    expect(fixture.repository.turns(session.id).map((turn) => turn.id)).toEqual([
      'aTurn',
      'zTurn',
      'laterTurn',
    ]);
    expect(fixture.repository.pendingTurns().map((turn) => turn.id)).toEqual([
      'aTurn',
      'zTurn',
      'laterTurn',
    ]);
    expect(fixture.repository.queuedWebMessages(session.id)).toEqual([
      'aTurn',
      'zTurn',
      'laterTurn',
    ]);
  } finally {
    await fixture.close();
  }
});
