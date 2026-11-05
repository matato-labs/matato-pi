import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, vi } from 'vitest';

import type { Session } from '../src/domain/sessions/index.js';
import { apiFixture } from './apiFixture.js';

import { checkMemoryCases } from './memoryCases.js';

test('legacy creation and external registration cannot create botless sessions', async () => {
  const { app, services, root } = await apiFixture();
  const file = join(root, 'history', 'registered.jsonl');

  writeFileSync(file, '{}');

  for (const payload of [
    {},
    { path: '/tmp' },
    { session_file: null },
    { session_file: file, name: 'Terminal' },
  ]) {
    const response = await app.inject({ method: 'POST', url: '/api/sessions', payload });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: 'Sessions belong to bots. Create a bot to start a conversation.',
    });
  }
  for (const payload of [{}, { agent_id: null }, { agent_id: '1' }, { agent_id: 0 }]) {
    expect(
      (await app.inject({ method: 'POST', url: '/api/ui/sessions', payload })).statusCode,
    ).toBe(422);
  }

  expect(services.sessions.list()).toEqual([]);
});

test('bot creation provisions one conversation and repeated opens reuse it without starting Pi', async () => {
  const { app, services } = await apiFixture();
  const created = await app.inject({
    method: 'POST',
    url: '/api/ui/agents',
    payload: { name: 'Assistant' },
  });
  const agentId = created.json<{ agent: { id: number } }>().agent.id;
  const canonical = services.sessions.list()[0]!;

  expect(canonical.agent_id).toBe(agentId);

  const open = vi.spyOn(services.sessions, 'open');
  const responses = await Promise.all(
    Array.from({ length: 5 }, () =>
      app.inject({ method: 'POST', url: '/api/ui/sessions', payload: { agent_id: agentId } }),
    ),
  );

  for (const response of responses) {
    expect(response.statusCode).toBe(200);
    expect(response.json<{ session: Session }>().session.id).toBe(canonical.id);
  }

  expect(open).not.toHaveBeenCalled();
  expect(services.sessions.list()).toHaveLength(1);
});

test('UI sessions read snapshots, rename, queue messages, and preserve the permanent conversation', async () => {
  const { app, services, repository } = await apiFixture();
  const agent = services.agents.create({ name: 'Assistant' });
  const session = await services.sessions.createForAgent(agent.id, { start: false });
  const open = vi.spyOn(services.sessions, 'open');
  const snapshot = await app.inject(`/api/ui/sessions/${session.id}/snapshot`);

  expect(snapshot.statusCode).toBe(200);
  expect(snapshot.json()).toMatchObject({
    sequence: 0,
    metadata: { id: session.id },
    view: { messages: [] },
  });
  expect(open).not.toHaveBeenCalled();

  const renamed = await app.inject({
    method: 'PATCH',
    url: `/api/ui/sessions/${session.id}`,
    payload: { name: 'Research' },
  });

  expect(renamed.json<{ session: Session }>().session.name).toBe('Research');

  const page = await app.inject(
    `/api/ui/sessions?agent_id=${agent.id}&search=Research&archived=false&page=1`,
  );

  expect(page.json()).toMatchObject({ total: 1, page: 1, page_size: 50 });

  const raw = vi.spyOn(services.sessions, 'command');

  for (const [type, message] of [
    ['prompt', 'Hello'],
    ['follow_up', 'More'],
    ['steer', 'Queued legacy input'],
  ] as const) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/ui/sessions/${session.id}/command`,
      payload: { type, message },
    });

    expect(response.statusCode).toBe(204);
  }

  expect(
    repository
      .turns(session.id)
      .map((turn) => [turn.source_kind, turn.input.message])
      .sort(),
  ).toEqual([
    ['web', 'Hello'],
    ['web', 'More'],
    ['web', 'Queued legacy input'],
  ]);
  expect(raw).not.toHaveBeenCalled();
  expect(
    (await app.inject({ method: 'POST', url: `/api/ui/sessions/${session.id}/stop` })).statusCode,
  ).toBe(204);
  expect(
    (await app.inject({ method: 'DELETE', url: `/api/ui/sessions/${session.id}` })).statusCode,
  ).toBe(409);
  expect(services.sessions.get(session.id)).not.toBeNull();
});

test.each([false, true])(
  'archived bots retain read-only navigation and reject new work, live=%s',
  async (live) => {
    const { app, services, repository } = await apiFixture();
    const agent = services.agents.create({ name: 'Archived history' });
    const session = services.sessions.list({ agentId: agent.id })[0]!;

    if (live) await services.sessions.open(session.id);

    services.agents.archive(agent.id);

    const response = await app.inject({
      method: 'POST',
      url: '/api/ui/sessions',
      payload: { agent_id: agent.id },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ session: Session }>().session.id).toBe(session.id);

    const rejected = await app.inject({
      method: 'POST',
      url: `/api/ui/sessions/${session.id}/command`,
      payload: { type: 'prompt', message: 'Must not run' },
    });

    expect(rejected.statusCode).toBe(422);
    expect(repository.turns(session.id)).toEqual([]);
  },
);

test('only message commands accept strict boolean global memory grants', async () => {
  const { app, services, repository } = await apiFixture();
  const agent = services.agents.create({ name: 'Memory permission' });
  const session = await services.sessions.createForAgent(agent.id);
  const url = `/api/ui/sessions/${session.id}/command`;

  for (const type of ['prompt', 'follow_up', 'steer']) {
    await checkMemoryCases(['true', 'false', 1, 0, null, {}, []], async (value) => {
      const rejected = await app.inject({
        method: 'POST',
        url,
        payload: {
          type,
          message: 'Forged grant',
          allow_global_memory_write: value,
        },
      });
      expect(rejected.statusCode).toBe(422);
    });
    await checkMemoryCases([true, false], async (value) => {
      const accepted = await app.inject({
        method: 'POST',
        url,
        payload: {
          type,
          message: `${type}:${value}`,
          allow_global_memory_write: value,
        },
      });
      expect(accepted.statusCode).toBe(204);
      expect(
        repository.turns(session.id).find((turn) => turn.input.message === `${type}:${value}`)
          ?.input,
      ).toEqual({ message: `${type}:${value}`, allow_global_memory_write: value });
    });
  }

  for (const command of [
    { type: 'abort' },
    { type: 'set_model', provider: 'test', modelId: 'test' },
    { type: 'set_thinking_level', level: 'off' },
  ]) {
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          payload: {
            ...command,
            allow_global_memory_write: true,
          },
        })
      ).statusCode,
    ).toBe(422);
  }
  expect(repository.turns(session.id)).toHaveLength(6);
});

test('UI command validation retains safe envelopes', async () => {
  const { app, services } = await apiFixture();
  const agent = services.agents.create({ name: 'Validation fixture' });
  const session = await services.sessions.createForAgent(agent.id);
  const malformed = await app.inject({
    method: 'POST',
    url: `/api/ui/sessions/${session.id}/command`,
    payload: { type: 'prompt', message: 42 },
  });

  expect(malformed.statusCode).toBe(422);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: `/api/ui/sessions/${session.id}/respond`,
        payload: { type: 'extension_ui_response', id: 'gone', confirmed: true },
      })
    ).statusCode,
  ).toBe(409);
  expect((await app.inject('/api/ui/sessions/missing/snapshot')).statusCode).toBe(404);
  expect((await app.inject('/api/ui/models')).statusCode).toBe(200);
});
