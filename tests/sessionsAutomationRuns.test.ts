import { expect, onTestFinished, test, vi } from 'vitest';

import { SessionsService } from '../src/domain/sessions/service.ts';
import { sessionFixture } from './sessionsFixture.ts';

const runAutomationResult = (
  service: SessionsService,
  ...args: Parameters<SessionsService['runAutomationResult']>
) => service.runAutomationResult(...args);

function fixture() {
  const storage = sessionFixture({ autoStart: false });
  const service = new SessionsService({
    repository: storage.repository,
    transcripts: storage.transcripts,
    pi: storage.pi,
    getAgent: (id) => storage.agents.get(id),
    resolveSettings: () => ({ model: null, thinkingLevel: 'off' }),
    scanIntervalMs: 10,
  });
  const agent = storage.agents.create({ name: 'Automation bot' });
  const standing = storage.repository.forAgent(agent.id)!;

  onTestFinished(async () => {
    await service.close();
    await storage.close();
  });

  return { ...storage, service, agent, standing };
}

test('each automation run starts an independent conversation and durably delivers its result', async () => {
  const { service, repository, agent, standing } = fixture();
  const first = await runAutomationResult(service, agent.id, standing.id, 'done');
  const second = await runAutomationResult(service, agent.id, standing.id, 'done');

  expect(new Set([standing.id, first.session_id, second.session_id]).size).toBe(3);

  for (const result of [first, second]) {
    expect(repository.get(result.session_id)).toMatchObject({
      source: 'automation',
      agent_id: agent.id,
    });
    expect(service.snapshot(result.session_id).view.messages).toMatchObject([
      { role: 'user', content: 'done' },
      { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(24000) }] },
    ]);
    expect(service.runtimes.has(result.session_id)).toBe(false);

    const delivery = repository.bySource(`automation-result:${result.turn_id}`)!;

    expect(delivery).toMatchObject({ session_id: standing.id, source_kind: 'automation_result' });
    expect(delivery.input.message).toContain(`"turn_id":"${result.turn_id}"`);
    expect(delivery.input.message).toContain(`"session_id":"${result.session_id}"`);
    expect(delivery.input.message).toContain('x'.repeat(23999));
    expect((await service.waitTurn(delivery.id)).status).toBe('completed');
  }

  expect(repository.turns(standing.id)).toHaveLength(2);
  expect(service.snapshot(standing.id).view.messages).toHaveLength(4);
  expect(repository.forAgent(agent.id)?.id).toBe(standing.id);
  expect(repository.unreadAgentIds()).toEqual([agent.id]);

  service.markRead(standing.id, repository.get(standing.id)!.unread_turn_ids);

  expect(repository.get(standing.id)?.unread_turn_ids).toEqual([]);
  expect(repository.get(first.session_id)?.unread_turn_ids).toEqual([first.turn_id]);
  expect(repository.get(second.session_id)?.unread_turn_ids).toEqual([second.turn_id]);
  expect(repository.unreadAgentIds()).toEqual([]);

  const later = service.submitTurn(standing.id, 'web:later', 'web', { message: 'done' });

  expect((await service.waitTurn(later.id)).status).toBe('completed');
  expect(repository.unreadAgentIds()).toEqual([agent.id]);
  service.markRead(standing.id, [later.id]);
  expect(repository.unreadAgentIds()).toEqual([]);
});

test.each(['string', 'blocks'] as const)(
  'large %s results deliver a bounded text excerpt while retaining the full durable result',
  async (format) => {
    const { service, repository, agent, standing } = fixture();
    const text = '\u0000"\\\n'.repeat(30000);
    const wait = service.waitTurn;

    vi.spyOn(service, 'waitTurn').mockImplementation(async (id, options) => {
      const turn = await wait(id, options);

      if (turn.source_kind !== 'automation') return turn;

      return repository.changeTurn(
        id,
        {
          result: {
            role: 'assistant',
            content:
              format === 'string'
                ? text
                : [
                    { type: 'thinking', thinking: 'private thinking must not be delivered' },
                    { type: 'text', text },
                  ],
          },
        },
        ['completed'],
      )!;
    });

    const result = await runAutomationResult(service, agent.id, standing.id, 'done');
    const delivery = repository.bySource(`automation-result:${result.turn_id}`)!;

    expect(JSON.stringify(result.result).length).toBeGreaterThan(100000);
    expect(result.result).toEqual(repository.getTurn(result.turn_id)?.result);
    expect(Buffer.byteLength(delivery.input.message)).toBeLessThan(100000);
    expect(delivery.input.message).toContain(`"turn_id":"${result.turn_id}"`);
    expect(delivery.input.message).toContain(`"session_id":"${result.session_id}"`);
    expect(delivery.input.message).toContain('result_excerpt');
    expect(delivery.input.message).not.toContain('private thinking');
    expect((await service.waitTurn(delivery.id)).status).toBe('completed');
  },
);

test('concurrent and repeated source keys reuse one isolated run and one result delivery', async () => {
  const { service, repository, agent, standing } = fixture();
  const run = () => runAutomationResult(service, agent.id, standing.id, 'done', 'job:one');
  const results = await Promise.all([run(), run()]);

  expect(results[0]).toEqual(results[1]);
  expect(await run()).toEqual(results[0]);
  expect(repository.list()).toHaveLength(2);
  expect(repository.turns(results[0]!.session_id)).toHaveLength(1);
  expect(repository.turns(standing.id)).toHaveLength(1);
  await expect(
    runAutomationResult(service, agent.id, standing.id, 'different', 'job:one'),
  ).rejects.toThrow('different input');
});

test('failed runs stop their runtime, retain their durable failure, and never deliver a result', async () => {
  const { service, repository, agent, standing } = fixture();
  const run = () => runAutomationResult(service, agent.id, standing.id, 'reject', 'job:failed');

  await expect(run()).rejects.toThrow('rejected');

  const failed = repository.bySource('job:failed')!;

  expect(failed).toMatchObject({ status: 'failed' });
  expect(service.runtimes.has(failed.session_id)).toBe(false);
  expect(repository.turns(standing.id)).toEqual([]);
  await expect(run()).rejects.toThrow('rejected');
  expect(repository.list()).toHaveLength(2);
  expect(repository.turns(failed.session_id)).toHaveLength(1);
});

test('ownership, archive state, input and source conflicts cannot create or expose run sessions', async () => {
  const { service, repository, agents, agent, standing } = fixture();
  const other = agents.create({ name: 'Other bot' });
  const otherSession = repository.forAgent(other.id)!;

  await expect(runAutomationResult(service, other.id, standing.id, 'done')).rejects.toThrow(
    'different agent',
  );
  await expect(runAutomationResult(service, agent.id, standing.id, ' ')).rejects.toThrow(
    'Empty turn input',
  );
  const first = await runAutomationResult(service, agent.id, standing.id, 'done', 'job:private');

  await expect(
    runAutomationResult(service, other.id, otherSession.id, 'done', 'job:private'),
  ).rejects.toThrow('different input');
  service.enqueue(standing.id, 'web:reserved', 'web', { message: 'done' });
  await expect(
    runAutomationResult(service, agent.id, standing.id, 'done', 'web:reserved'),
  ).rejects.toThrow('different input');
  agents.archive(agent.id);
  await expect(runAutomationResult(service, agent.id, standing.id, 'done')).rejects.toThrow(
    'archived',
  );
  expect(
    repository
      .list()
      .map((session) => session.id)
      .sort(),
  ).toEqual([standing.id, otherSession.id, first.session_id].sort());
});

test('a completed run with failed delivery resumes after service restart without reexecution', async () => {
  const { service, repository, transcripts, pi, agents, agent, standing } = fixture();
  const submit = service.submitTurn;
  const delivery = vi.spyOn(service, 'submitTurn').mockImplementation((id, key, kind, input) => {
    if (kind === 'automation_result') throw new Error('Delivery unavailable');

    return submit(id, key, kind, input);
  });

  await expect(
    runAutomationResult(service, agent.id, standing.id, 'done', 'job:restart'),
  ).rejects.toThrow('Delivery unavailable');

  const completed = repository.bySource('job:restart')!;

  expect(completed.status).toBe('completed');
  expect(repository.turns(standing.id)).toEqual([]);
  expect(service.runtimes.has(completed.session_id)).toBe(false);
  delivery.mockRestore();
  await service.close();

  const restarted = new SessionsService({
    repository,
    transcripts,
    pi,
    getAgent: (id) => agents.get(id),
    resolveSettings: () => ({ model: null, thinkingLevel: 'off' }),
  });

  try {
    const result = await runAutomationResult(
      restarted,
      agent.id,
      standing.id,
      'done',
      'job:restart',
    );

    expect(result.turn_id).toBe(completed.id);
    expect(repository.turns(completed.session_id)).toHaveLength(1);
    expect(repository.turns(standing.id)).toHaveLength(1);
    expect(repository.list()).toHaveLength(2);
    expect(repository.bySource(`automation-result:${completed.id}`)).toMatchObject({
      session_id: standing.id,
      source_kind: 'automation_result',
    });
  } finally {
    await restarted.close();
  }
});

test('delivery remains durable when runtime shutdown fails and retry does not duplicate it', async () => {
  const { service, repository, agent, standing } = fixture();
  const stop = vi.spyOn(service, 'stopRuntime').mockRejectedValueOnce(new Error('Stop failed'));

  await expect(
    runAutomationResult(service, agent.id, standing.id, 'done', 'job:cleanup'),
  ).rejects.toThrow('Stop failed');

  const turn = repository.bySource('job:cleanup')!;

  expect(repository.bySource(`automation-result:${turn.id}`)).not.toBeNull();
  stop.mockRestore();
  expect(await runAutomationResult(service, agent.id, standing.id, 'done', 'job:cleanup')).toEqual({
    turn_id: turn.id,
    session_id: turn.session_id,
    result: turn.result,
  });
  expect(repository.turns(standing.id)).toHaveLength(1);
  expect(service.runtimes.has(turn.session_id)).toBe(false);
});
