import type { RawData, WebSocket } from 'ws';
import { expect, test, vi } from 'vitest';

import type { SnapshotEvent } from '../src/shared/apiTypes.ts';
import { applySessionChange } from '../src/shared/sessionProtocol.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';
import { apiFixture } from './apiFixture.ts';

type QueueSnapshot = SnapshotEvent;

function nextFrame(socket: WebSocket, sessionId: string): Promise<QueueSnapshot> {
  return new Promise((resolve) =>
    socket.once('message', (data: RawData) =>
      resolve(parseSessionEvent(data.toString(), sessionId)!),
    ),
  );
}

test('cancelling one queued web turn publishes its removal without stopping active or other work', async () => {
  const { app, services, repository, pi } = await apiFixture();
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Queue controls' }).id,
    { start: false },
  );
  const start = pi.start;
  const stop = vi.fn(async () => {});

  vi.spyOn(pi, 'start').mockImplementation((options) => ({ ...start(options), stop }));

  const active = services.sessions.submitTurn(session.id, 'active', 'web', { message: 'Active' });

  await expect.poll(() => services.sessions.getTurn(active.id)?.status).toBe('waiting');

  const first = services.sessions.submitTurn(session.id, 'first', 'web', { message: 'Same text' });
  const other = services.sessions.submitTurn(session.id, 'other', 'web', { message: 'Same text' });
  const automation = services.sessions.submitTurn(session.id, 'automation', 'automation', {
    message: 'Automation',
  });
  const activeBefore = repository.getTurn(active.id);
  const otherBefore = repository.getTurn(other.id);
  const automationBefore = repository.getTurn(automation.id);
  const before = services.sessions.snapshot(session.id);
  const expected = repository.queuedWebTurns(session.id);

  expect(before.view.queued_turns).toEqual(expected);
  expect(expected.map((turn) => turn.id).sort()).toEqual([first.id, other.id].sort());
  expect(before.view.queue.followUp).toEqual(['Same text', 'Same text']);

  let initial!: Promise<QueueSnapshot>;
  const socket = await app.injectWS(
    `/api/ui/events?session_id=${session.id}`,
    {},
    {
      onInit: (client) => {
        initial = nextFrame(client, session.id);
      },
    },
  );

  try {
    const snapshot = await initial;

    if (snapshot.type !== 'snapshot') throw new Error('Expected initial snapshot');

    expect(snapshot.view.queued_turns).toEqual(expected);

    const changed = nextFrame(socket, session.id);
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/ui/sessions/${session.id}/queue/${first.id}`,
    });

    expect(response.statusCode).toBe(204);
    expect(repository.getTurn(first.id)?.status).toBe('cancelled');
    expect(repository.getTurn(active.id)).toEqual(activeBefore);
    expect(repository.getTurn(other.id)).toEqual(otherBefore);
    expect(repository.getTurn(automation.id)).toEqual(automationBefore);
    expect(stop).not.toHaveBeenCalled();

    const update = await changed;

    expect(update.sequence).toBeGreaterThan(before.sequence);
    if (update.type !== 'change') throw new Error('Expected incremental change');

    const next = applySessionChange(snapshot, update);

    expect(next.view.queued_turns).toEqual([{ id: other.id, message: 'Same text' }]);
    expect(next.view.queue?.followUp).toEqual(['Same text']);
    expect((await app.inject(`/api/ui/sessions/${session.id}/snapshot`)).json()).toMatchObject({
      view: { queued_turns: [{ id: other.id, message: 'Same text' }] },
    });
    expect((await services.sessions.waitTurn(first.id)).status).toBe('cancelled');
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/ui/sessions/${session.id}/queue/${first.id}`,
        })
      ).statusCode,
    ).toBe(409);
  } finally {
    socket.terminate();
  }
});

test('queue cancellation rejects missing, foreign-session, and non-web turns without mutation', async () => {
  const { app, services, repository } = await apiFixture({ autoStart: false });
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Owner' }).id,
    { start: false },
  );
  const foreignSession = await services.sessions.createForAgent(
    services.agents.create({ name: 'Other owner' }).id,
    { start: false },
  );
  const foreign = services.sessions.submitTurn(foreignSession.id, 'foreign', 'web', {
    message: 'Other',
  });
  const nonWeb = services.sessions.submitTurn(session.id, 'non-web', 'automation', {
    message: 'Job',
  });
  const before = repository.turns();

  for (const [id, turnId] of [
    [session.id, 'missing'],
    [session.id, foreign.id],
    [session.id, nonWeb.id],
    ['missing', foreign.id],
  ]) {
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/ui/sessions/${id}/queue/${turnId}`,
    });

    expect(response.statusCode).toBe(404);
  }

  expect(repository.turns()).toEqual(before);
});

test.each(['dispatching', 'running', 'waiting', 'uncertain', 'completed', 'failed'] as const)(
  'stale queue cancellation rejects %s turns and never invokes runtime cancellation',
  async (status) => {
    const { app, services, repository } = await apiFixture({ autoStart: false });
    const session = await services.sessions.createForAgent(
      services.agents.create({ name: 'Stale queue' }).id,
      { start: false },
    );
    const turn = services.sessions.submitTurn(session.id, 'stale', 'web', {
      message: 'Dispatched',
    });

    expect(repository.claim(turn.id)?.status).toBe('dispatching');
    repository.changeTurn(turn.id, { status });

    const before = repository.getTurn(turn.id);
    const cancel = vi.spyOn(services.sessions, 'cancelTurn');
    const stop = vi.spyOn(services.sessions, 'stop');
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/ui/sessions/${session.id}/queue/${turn.id}`,
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'Turn is no longer queued' });
    expect(repository.getTurn(turn.id)).toEqual(before);
    expect(cancel).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  },
);
