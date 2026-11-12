import { expect, onTestFinished, test, vi } from 'vitest';

import {
  createAutomationsService,
  createAutomationRuntime,
  validSchedule,
  type Automation,
  type ScheduleFactory,
} from '../src/domain/automations/index.ts';
import { ValidationError } from '../src/domain/settings/index.ts';
import { createAutomationsRepository } from '../src/storage/automationsRepository.ts';
import { createSessionsRepository } from '../src/storage/sessionsRepository.ts';
import { storageFixture } from './storageFixtures.ts';

function fixture() {
  const storage = storageFixture();
  const agent = storage.agents.create({
    name: 'Agent',
    instructions: 'Agent instructions',
    model: 'provider/agent-model',
  });
  const runAutomation = vi
    .fn<(agentId: number, sessionId: string, prompt: string) => Promise<void>>()
    .mockResolvedValue();
  const onChanged = vi.fn();
  const service = createAutomationsService({
    repository: createAutomationsRepository(storage),
    agents: storage.agents,
    sessions: { runAutomation },
    onChanged,
  });
  const input = {
    agent_id: agent.id,
    job_name: 'daily',
    schedule: '0 9 * * *',
    user_prompt: 'Review work',
  };

  return { ...storage, agent, service, input, runAutomation, onChanged };
}

function schedules() {
  const callbacks: Array<() => Promise<void>> = [];
  const stopped: Array<boolean> = [];
  const resumed: Array<boolean> = [];
  const createSchedule: ScheduleFactory = (_pattern, run) => {
    const index = callbacks.push(run) - 1;

    stopped[index] = false;
    resumed[index] = false;

    return {
      stop: () => {
        stopped[index] = true;
      },
      resume: () => {
        resumed[index] = true;
      },
    };
  };

  return { callbacks, stopped, resumed, createSchedule };
}

const record = (overrides: Partial<Automation> = {}): Automation => ({
  id: 1,
  agent_id: 1,
  session_id: 'persistent',
  job_name: 'daily',
  enabled: true,
  schedule: '0 9 * * *',
  user_prompt: 'Review',
  can_overlap: false,
  inserted_at: '',
  updated_at: '',
  ...overrides,
});

test('jobs reuse the bot idle session, keep ownership immutable and retain history after deletion', () => {
  const { service, input, sqlite, onChanged, agents } = fixture();
  const job = service.create({ ...input, session_id: 'spoofed' });

  expect(job).toMatchObject({
    agent_id: input.agent_id,
    enabled: true,
    can_overlap: false,
  });
  expect(job.session_id).toMatch(/^[A-Za-z0-9_-]{12}$/);
  expect(sqlite.prepare('SELECT * FROM remote_sessions').get()).toMatchObject({
    id: job.session_id,
    name: 'Agent',
    agent_id: input.agent_id,
    source: 'general',
    status: 'idle',
    session_file: null,
    pi_session_id: null,
  });
  expect(() =>
    sqlite.prepare('DELETE FROM remote_sessions WHERE id = ?').run(job.session_id),
  ).toThrow(/FOREIGN KEY/);
  expect(service.update(job.id, { job_name: 'Renamed', session_id: 'changed' }).session_id).toBe(
    job.session_id,
  );

  const other = agents.create({ name: 'Other' });

  expect(() => service.update(job.id, { agent_id: other.id })).toThrow(ValidationError);
  expect(() => service.update(job.id, { agent_id: 999 })).toThrow(
    expect.objectContaining({
      errors: { agent_id: ['cannot be changed', 'does not exist'] },
    }),
  );
  expect(() => service.update(job.id, { agent_id: null })).toThrow(ValidationError);
  expect(service.get(job.id)?.agent_id).toBe(input.agent_id);
  expect(service.delete(job.id).id).toBe(job.id);
  expect(service.get(job.id)).toBeNull();
  expect(
    sqlite.prepare('SELECT id FROM remote_sessions WHERE agent_id = ?').get(input.agent_id),
  ).toEqual({
    id: job.session_id,
  });
  expect(onChanged).toHaveBeenCalledTimes(3);
});

test('new jobs select the standing session rather than automation runs or transcript history', () => {
  const { service, input, sqlite, agent } = fixture();
  const repository = createSessionsRepository(sqlite);
  const standing = repository.forAgent(agent.id)!;

  for (const [index, source] of ['automation', 'history'].entries())
    repository.insert({ ...standing, id: `isolatedRun${index}`, source });

  expect(service.create(input).session_id).toBe(standing.id);
});

test('duplicate names and invalid inputs roll back all session creation and partial edits', () => {
  const { service, input, sqlite } = fixture();
  const first = service.create(input);
  const second = service.create({ ...input, job_name: 'other' });
  const sessions = sqlite.prepare('SELECT * FROM remote_sessions').all();

  expect(second.session_id).toBe(first.session_id);
  expect(sessions).toHaveLength(1);
  expect(() => service.create(input)).toThrow(ValidationError);
  expect(() =>
    service.create({
      ...input,
      job_name: 'invalid',
      enabled: false,
      schedule: 'invalid',
    }),
  ).toThrow(ValidationError);
  expect(() =>
    service.update(second.id, {
      job_name: input.job_name,
      user_prompt: 'Lost',
    }),
  ).toThrow(ValidationError);
  expect(() => service.update(second.id, { enabled: false, schedule: 'invalid' })).toThrow(
    ValidationError,
  );
  expect(service.list()).toEqual([first, second]);
  expect(sqlite.prepare('SELECT * FROM remote_sessions').all()).toEqual(sessions);
});

test.each([
  { agent_id: null },
  { agent_id: -1 },
  { job_name: '  ' },
  { user_prompt: '' },
  { schedule: '' },
  { enabled: null },
  { can_overlap: null },
])('requires valid ownership and fields %#', (overrides) => {
  const { service, input, sqlite } = fixture();

  expect(() => service.create({ ...input, ...overrides })).toThrow(ValidationError);
  expect(service.list()).toEqual([]);
  expect(sqlite.prepare('SELECT * FROM remote_sessions').all()).toHaveLength(1);
});

test('runs through injected durable session service and keeps session identity after failure/retry/deletion', async () => {
  const { service, input, runAutomation } = fixture();
  const job = service.create(input);

  await service.run(job);
  runAutomation.mockRejectedValueOnce(new Error('Bot rejected prompt'));

  await expect(service.run(job.id)).rejects.toThrow('Bot rejected prompt');

  await service.run(job.id);
  service.delete(job.id);
  await service.run(job);

  expect(runAutomation.mock.calls).toEqual(
    Array.from({ length: 4 }, () => [job.agent_id, job.session_id, job.user_prompt]),
  );
  await expect(service.run(job.id)).rejects.toThrow('Automation not found');
});

test('archived agents may own idle history but cannot execute jobs', async () => {
  const { service, input, agents, runAutomation, agent, sqlite } = fixture();

  agents.archive(agent.id);

  const job = service.create(input);

  await expect(service.run(job)).rejects.toThrow('Agent is archived or missing');
  expect(runAutomation).not.toHaveBeenCalled();
  expect(sqlite.prepare('SELECT status,session_file FROM remote_sessions').get()).toEqual({
    status: 'idle',
    session_file: null,
  });
});

test('validates five/six-part cron and does not expose removed job execution fields', () => {
  const { service, input } = fixture();

  expect(validSchedule('*/5 * * * * *')).toBe(true);
  expect(validSchedule('0 9 * * *')).toBe(true);
  expect(validSchedule('0 0 9 * * * *')).toBe(false);

  const extra = {
    ...input,
    use_skill: true,
    monitor: true,
    model: 'job-model',
    thinking_level: 'low',
  };
  const job = service.create(extra);

  for (const key of ['use_skill', 'monitor', 'model', 'thinking_level'])
    expect(job).not.toHaveProperty(key);
});

test('Matato watcher retains previous schedules on failed reload and retries unchanged failed input', async () => {
  const factory = schedules();
  const error = vi.fn();
  let jobs = [record()];
  const runtime = createAutomationRuntime({
    load: () => jobs,
    run: async () => {},
    onError: error,
    createSchedule: factory.createSchedule,
  });

  onTestFinished(runtime.stop);
  await runtime.poll();

  expect(runtime.names()).toEqual(['daily']);
  expect(factory.resumed).toEqual([true]);

  jobs = [
    record({ job_name: 'next' }),
    record({
      id: 2,
      job_name: 'disabled',
      enabled: false,
      schedule: 'invalid',
    }),
  ];
  await runtime.poll();
  await runtime.poll();

  expect(error).toHaveBeenCalledTimes(1);
  expect(runtime.names()).toEqual(['daily']);
  expect(factory.stopped).toEqual([false]);

  jobs = [record({ job_name: 'next' }), record({ id: 2, job_name: 'disabled', enabled: false })];
  await runtime.poll();

  expect(runtime.names()).toEqual(['next']);
  expect(factory.stopped).toEqual([true, false]);
});

test('Matato scheduler blocks same-job overlap across reload and deletion never cancels active work', async () => {
  const factory = schedules();
  let finish = () => {};
  const running = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const execute = vi.fn(() => running);
  let jobs = [record()];
  const runtime = createAutomationRuntime({
    load: () => jobs,
    run: execute,
    onError: vi.fn(),
    createSchedule: factory.createSchedule,
  });

  onTestFinished(runtime.stop);
  await runtime.poll();

  const active = factory.callbacks[0]();

  await factory.callbacks[0]();
  jobs = [record({ user_prompt: 'Updated' })];
  await runtime.poll();
  await factory.callbacks[1]();

  expect(execute).toHaveBeenCalledTimes(1);

  jobs = [];
  await runtime.poll();

  expect(runtime.names()).toEqual([]);

  finish();
  await active;

  expect(execute).toHaveBeenCalledTimes(1);
});

test('overlap opt-in, scheduler failure cleanup and stopped callbacks are preserved', async () => {
  const factory = schedules();
  const execute = vi.fn(async () => {
    throw new Error('mock Pi failure');
  });
  const error = vi.fn();
  const runtime = createAutomationRuntime({
    load: () => [record({ can_overlap: true })],
    run: execute,
    onError: error,
    createSchedule: factory.createSchedule,
  });

  await runtime.poll();
  await Promise.all([factory.callbacks[0](), factory.callbacks[0]()]);

  expect(execute).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledTimes(2);

  await factory.callbacks[0]();

  expect(execute).toHaveBeenCalledTimes(3);

  runtime.stop();
  await factory.callbacks[0]();

  expect(execute).toHaveBeenCalledTimes(3);
});

test('watcher polling stops cleanly and never schedules overlapping loads', async () => {
  vi.useFakeTimers();

  let finish: (jobs: Array<Automation>) => void = () => {};
  const load = vi.fn(
    () =>
      new Promise<Array<Automation>>((resolve) => {
        finish = resolve;
      }),
  );
  const factory = schedules();
  const runtime = createAutomationRuntime({
    load,
    run: async () => {},
    onError: vi.fn(),
    createSchedule: factory.createSchedule,
  });

  onTestFinished(() => {
    runtime.stop();
    vi.useRealTimers();
  });

  const started = runtime.start();

  await runtime.poll();

  expect(load).toHaveBeenCalledTimes(1);

  runtime.stop();
  finish([record()]);
  await started;
  await vi.advanceTimersByTimeAsync(10_000);

  expect(load).toHaveBeenCalledTimes(1);
  expect(factory.callbacks).toEqual([]);
});
