import type { RawData, WebSocket } from 'ws';
import { expect, test, vi } from 'vitest';

import type { RuntimeStart, SessionRecord } from '../src/domain/sessions/index.ts';
import { apiFixture } from './apiFixture.ts';

function nextFrame(socket: WebSocket, readId?: string): Promise<{ metadata: SessionRecord }> {
  return new Promise((resolve) => {
    const listener = (data: RawData) => {
      const frame = JSON.parse(data.toString()) as { metadata: SessionRecord };

      if (readId && frame.metadata.unread_turn_ids.includes(readId)) return;

      socket.off('message', listener);
      resolve(frame);
    };

    socket.on('message', listener);
  });
}

test('read API scopes explicit snapshot IDs and publishes updated metadata to other clients', async () => {
  const { app, services, repository } = await apiFixture();
  const agent = services.agents.create({ name: 'Unread bot' });
  const session = await services.sessions.createForAgent(agent.id, { start: false });
  const other = await services.sessions.createForAgent(
    services.agents.create({ name: 'Other bot' }).id,
    { start: false },
  );
  const complete = (sessionId: string, key: string) => {
    const turn = services.sessions.submitTurn(sessionId, key, 'test', { message: key });

    repository.changeTurn(
      turn.id,
      { status: 'completed', result: { role: 'assistant', content: key } },
      ['queued'],
    );

    return turn.id;
  };
  const firstId = complete(session.id, 'first');
  const foreignId = complete(other.id, 'foreign');
  const snapshot = (await app.inject(`/api/ui/sessions/${session.id}/snapshot`)).json<{
    metadata: SessionRecord;
  }>();

  expect(snapshot.metadata.unread_turn_ids).toEqual([firstId]);
  expect((await app.inject('/api/ui/agents')).json()).toMatchObject({
    agents: expect.arrayContaining([{ ...agent, has_unread: true, is_working: false }]),
  });
  expect((await app.inject('/api/ui/sessions')).json()).toMatchObject({
    sessions: expect.arrayContaining([
      expect.objectContaining({ id: session.id, unread_turn_ids: [firstId] }),
    ]),
  });

  const laterId = complete(session.id, 'later');
  const pending = services.sessions.submitTurn(session.id, 'pending', 'test', {
    message: 'pending',
  });
  const catalogChanged = vi.fn();
  const unsubscribe = services.sessions.subscribeCatalog(catalogChanged);
  let initial!: Promise<{ metadata: SessionRecord }>;
  const socket = await app.injectWS(
    `/api/ui/events?session_id=${session.id}`,
    {},
    {
      onInit: (client) => {
        initial = nextFrame(client);
      },
    },
  );

  try {
    expect((await initial).metadata.unread_turn_ids.sort()).toEqual([firstId, laterId].sort());

    const changed = nextFrame(socket, firstId);
    const response = await app.inject({
      method: 'POST',
      url: `/api/ui/sessions/${session.id}/read`,
      payload: {
        turn_ids: [...snapshot.metadata.unread_turn_ids, firstId, foreignId, pending.id, 'absent'],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      session: { id: session.id, unread_turn_ids: [laterId] },
    });
    expect((await changed).metadata.unread_turn_ids).toEqual([laterId]);
    expect(catalogChanged).toHaveBeenCalled();
    expect(services.sessions.get(other.id)?.unread_turn_ids).toEqual([foreignId]);

    const repeated = await app.inject({
      method: 'POST',
      url: `/api/ui/sessions/${session.id}/read`,
      payload: { turn_ids: [firstId] },
    });

    expect(repeated.json()).toMatchObject({ session: { unread_turn_ids: [laterId] } });

    await app.inject({
      method: 'POST',
      url: `/api/ui/sessions/${session.id}/read`,
      payload: { turn_ids: [laterId] },
    });
    services.sessions.archive(session.id);

    expect((await app.inject('/api/ui/agents')).json()).toMatchObject({
      agents: expect.arrayContaining([
        expect.objectContaining({ id: agent.id, has_unread: false }),
      ]),
    });
  } finally {
    unsubscribe();
    socket.terminate();
  }
});

test('snapshot captures IDs before view creation so a later completed answer stays unread', async () => {
  const { app, services, repository } = await apiFixture();
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Race bot' }).id,
    { start: false },
  );
  const turn = services.sessions.submitTurn(session.id, 'race', 'test', { message: 'race' });
  const snapshot = services.sessions.snapshot(session.id);

  vi.spyOn(services.sessions, 'snapshot').mockImplementationOnce(() => {
    repository.changeTurn(
      turn.id,
      { status: 'completed', result: { role: 'assistant', content: 'Arrived later' } },
      ['queued', 'dispatching', 'waiting'],
    );

    return snapshot;
  });

  const response = (await app.inject(`/api/ui/sessions/${session.id}/snapshot`)).json<{
    metadata: SessionRecord;
  }>();

  expect(response.metadata.unread_turn_ids).toEqual([]);

  const read = await app.inject({
    method: 'POST',
    url: `/api/ui/sessions/${session.id}/read`,
    payload: { turn_ids: response.metadata.unread_turn_ids },
  });

  expect(read.json()).toMatchObject({ session: { unread_turn_ids: [turn.id] } });
});

test('agent catalog follows live work through completion and stop', async () => {
  const { app, services, pi } = await apiFixture();
  const start = vi.spyOn(pi, 'start');
  const agent = services.agents.create({ name: 'Working bot' });
  const session = await services.sessions.createForAgent(agent.id);
  const runtime = start.mock.calls[0]![0] as RuntimeStart;
  const expectWorking = async (working: boolean) => {
    expect((await app.inject('/api/ui/agents')).json()).toMatchObject({
      agents: [expect.objectContaining({ id: agent.id, is_working: working })],
    });
  };

  for (const type of ['agent_start', 'auto_retry_start', 'compaction_start'] as const) {
    runtime.onEvent({ type });
    await expectWorking(true);
  }

  runtime.onEvent({ type: 'extension_ui_request', id: 'confirm', method: 'confirm' });
  await expectWorking(true);
  runtime.onEvent({ type: 'agent_end' });
  await expectWorking(true);
  runtime.onEvent({ type: 'agent_settled' });
  await expectWorking(false);
  runtime.onEvent({ type: 'agent_start' });
  await expectWorking(true);
  await services.sessions.stop(session.id);
  await expectWorking(false);
});

test('read API rejects malformed bodies and missing sessions', async () => {
  const { app, services } = await apiFixture();
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Validation bot' }).id,
    { start: false },
  );

  for (const payload of [
    {},
    { turn_ids: 'all' },
    { turn_ids: [1] },
    { turn_ids: [''] },
    { turn_ids: [], all: true },
  ]) {
    expect(
      (await app.inject({ method: 'POST', url: `/api/ui/sessions/${session.id}/read`, payload }))
        .statusCode,
    ).toBe(422);
  }

  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/ui/sessions/missing/read',
        payload: { turn_ids: [] },
      })
    ).statusCode,
  ).toBe(404);
});
