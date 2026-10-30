import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cron } from 'croner';
import { expect, onTestFinished, test, vi } from 'vitest';
import { createAutomationRuntime, type Automation } from '../src/domain/automations/index.js';

const automation: Automation = {
  id: 1,
  agent_id: 1,
  session_id: 'dstFixture01',
  job_name: 'dstFixture',
  enabled: true,
  schedule: '30 2 * * *',
  user_prompt: 'Never dispatch to Pi',
  can_overlap: false,
  inserted_at: '',
  updated_at: '',
};

async function scheduledCron(options: {
  start: string;
  schedule?: string;
  timezone?: string;
  environmentTimezone?: string;
}) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(options.start));
  vi.stubEnv('WEB_APP_TIME_ZONE', options.environmentTimezone);
  vi.stubEnv('TZ', 'UTC');
  const directory = mkdtempSync(join(tmpdir(), 'automationDst'));
  const config = join(directory, 'config.json');
  const record = { ...automation, schedule: options.schedule ?? automation.schedule };
  const save = (records: Array<Automation>) => writeFileSync(config, JSON.stringify(records));
  save([record]);
  const resume = vi.spyOn(Cron.prototype, 'resume');
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const times: Array<string> = [];
  const run = vi.fn<(record: Automation) => Promise<void>>(async () => {
    times.push(new Date().toISOString());
  });
  const onError = vi.fn();
  const runtime = createAutomationRuntime({
    load: () => JSON.parse(readFileSync(config, 'utf8')) as Array<Automation>,
    run,
    onError,
    ...(options.timezone === undefined ? {} : { timezone: options.timezone }),
  });
  onTestFinished(() => {
    runtime.stop();
    const remainingTimers = vi.getTimerCount();
    const positiveDelays = timers.mock.calls.every(([, delay]) => delay !== undefined && delay > 0);
    rmSync(directory, { recursive: true, force: true });
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    expect(remainingTimers).toBe(0);
    expect(positiveDelays).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });
  await runtime.poll();
  expect(resume).toHaveBeenCalledTimes(1);
  const cron = () => {
    const instance = resume.mock.contexts.at(-1);
    // Observe the real default constructor, not a replacement scheduler or fake Croner.
    expect(instance).toBeInstanceOf(Cron);
    return instance as Cron;
  };
  return { cron, run, times, runtime, save, record };
}

async function advanceTo(instant: string): Promise<void> {
  const delay = new Date(instant).getTime() - Date.now();
  expect(delay).toBeGreaterThan(0);
  await vi.advanceTimersByTimeAsync(delay);
}

const fixedSchedules = [
  { schedule: '30 2 * * *', second: '00' },
  { schedule: '17 30 2 * * *', second: '17' },
];

for (const { schedule, second } of fixedSchedules) {
  test(`Quantum spring gap is skipped, not shifted, and the next normal day runs (${schedule})`, async () => {
    const { cron, run, times, record } = await scheduledCron({ start: '2026-03-29T00:59:59Z', schedule });
    expect(cron().options.timezone).toBe('Europe/Berlin');
    await advanceTo('2026-03-29T02:00:00Z');
    expect(run).not.toHaveBeenCalled();
    const next = `2026-03-30T00:30:${second}.000Z`;
    expect(cron().nextRun()?.toISOString()).toBe(next);
    await advanceTo(next);
    expect(times).toEqual([next]);
    expect(run).toHaveBeenCalledExactlyOnceWith(record);
  });

  test(`Quantum autumn fold skips both occurrences and the next normal day runs (${schedule})`, async () => {
    const { cron, run, times, record } = await scheduledCron({ start: '2026-10-24T23:59:59Z', schedule });
    await advanceTo('2026-10-25T02:00:00Z');
    expect(run).not.toHaveBeenCalled();
    const next = `2026-10-26T01:30:${second}.000Z`;
    expect(cron().nextRun()?.toISOString()).toBe(next);
    await advanceTo(next);
    expect(times).toEqual([next]);
    expect(run).toHaveBeenCalledExactlyOnceWith(record);
  });

  test(`starting and reloading during the Berlin fold never schedules a past timer (${schedule})`, async () => {
    const { cron, runtime, save, record, times } = await scheduledCron({
      start: '2026-10-25T01:00:00Z',
      schedule,
    });
    expect(cron().nextRun()!.getTime()).toBeGreaterThan(Date.now());
    const previous = cron();
    await advanceTo('2026-10-25T01:10:00Z');
    save([{ ...record, user_prompt: 'Reloaded without any live jobs' }]);
    await runtime.poll();
    expect(previous.isStopped()).toBe(true);
    expect(cron()).not.toBe(previous);
    expect(cron().nextRun()!.getTime()).toBeGreaterThan(Date.now());
    await advanceTo('2026-10-25T02:00:00Z');
    expect(times).toEqual([]);
    const next = `2026-10-26T01:30:${second}.000Z`;
    await advanceTo(next);
    expect(times).toEqual([next]);
  });

  test(`a valid callback delayed by several seconds still runs (${schedule})`, async () => {
    const due = new Date(`2026-03-30T00:30:${second}Z`).getTime();
    const { times } = await scheduledCron({ start: new Date(due - 1000).toISOString(), schedule });
    // Moving wall time without firing timers models a stalled event loop.
    vi.setSystemTime(due + 6000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(times).toEqual([new Date(due + 7000).toISOString()]);
  });
}

for (const { schedule, second } of [
  { schedule: '*/15 * * * *', second: '00' },
  { schedule: '17 */15 * * * *', second: '17' },
]) {
  test(`intervals skip the whole repeated hour on both passes (${schedule})`, async () => {
    const { times, cron, runtime, save, record } = await scheduledCron({
      start: '2026-10-24T23:44:59Z',
      schedule,
    });
    await advanceTo('2026-10-25T01:00:00Z');
    expect(times).toEqual([`2026-10-24T23:45:${second}.000Z`]);
    save([{ ...record, user_prompt: 'Reload interval during the second pass' }]);
    await runtime.poll();
    expect(cron().nextRun()!.getTime()).toBeGreaterThan(Date.now());
    await advanceTo('2026-10-25T02:16:00Z');
    expect(times).toEqual([
      `2026-10-24T23:45:${second}.000Z`,
      `2026-10-25T02:00:${second}.000Z`,
      `2026-10-25T02:15:${second}.000Z`,
    ]);
  });

  test(`intervals continue at valid local times after the spring gap (${schedule})`, async () => {
    const { times } = await scheduledCron({ start: '2026-03-29T00:44:59Z', schedule });
    await advanceTo('2026-03-29T01:16:00Z');
    expect(times).toEqual([
      `2026-03-29T00:45:${second}.000Z`,
      `2026-03-29T01:00:${second}.000Z`,
      `2026-03-29T01:15:${second}.000Z`,
    ]);
  });
}

test.each([
  {
    transition: 'fold',
    start: '2026-04-04T14:29:59Z',
    schedule: '45 1 * * *',
    after: '2026-04-04T16:00:00Z',
    next: '2026-04-05T15:15:00.000Z',
  },
  {
    transition: 'gap',
    start: '2026-10-03T15:29:59Z',
    schedule: '17 15 2 * * *',
    after: '2026-10-03T16:00:00Z',
    next: '2026-10-04T15:15:17.000Z',
  },
])('Lord Howe half-hour $transition skips invalid local times', async ({ start, schedule, after, next }) => {
  const { times, cron } = await scheduledCron({ start, schedule, timezone: 'Australia/Lord_Howe' });
  await advanceTo(after);
  expect(times).toEqual([]);
  expect(cron().nextRun()?.toISOString()).toBe(next);
  await advanceTo(next);
  expect(times).toEqual([next]);
});

test('Lord Howe intervals skip only the ambiguous half hour on both passes', async () => {
  const { times } = await scheduledCron({
    start: '2026-04-04T14:14:59Z',
    schedule: '*/15 * * * *',
    timezone: 'Australia/Lord_Howe',
  });
  await advanceTo('2026-04-04T15:46:00Z');
  expect(times).toEqual(['2026-04-04T14:15:00.000Z', '2026-04-04T15:30:00.000Z', '2026-04-04T15:45:00.000Z']);
});

test.each([
  {
    name: 'valid occurrence delayed into the ambiguous hour',
    schedule: '59 1 * * *',
    start: '2026-10-24T23:58:59Z',
    delayed: '2026-10-25T00:00:04Z',
    expected: ['2026-10-25T00:00:05.000Z'],
  },
  {
    name: 'ambiguous occurrence delayed beyond the fold',
    schedule: '30 2 * * *',
    start: '2026-10-25T00:29:59Z',
    delayed: '2026-10-25T02:29:59Z',
    expected: [],
  },
  {
    name: 'gap-shifted occurrence delayed until a matching normal time',
    schedule: '30 2 * * *',
    start: '2026-03-29T00:59:59Z',
    delayed: '2026-03-30T00:29:59Z',
    expected: [],
  },
])('filters the planned time, not callback wall time: $name', async ({ schedule, start, delayed, expected }) => {
  const { times } = await scheduledCron({ start, schedule });
  vi.setSystemTime(new Date(delayed));
  await vi.advanceTimersByTimeAsync(1000);
  expect(times).toEqual(expected);
});

test.each(['0 9 1 * MON', '17 0 9 1 * MON'])(
  'Quantum requires both day of month AND weekday (%s)',
  async (schedule) => {
    const { cron, times, record, run } = await scheduledCron({ start: '2026-11-01T10:00:00Z', schedule });
    const second = schedule.startsWith('17 ') ? '17' : '00';
    const next = `2027-02-01T08:00:${second}.000Z`;
    expect(cron().options.domAndDow).toBe(true);
    expect(cron().nextRun()?.toISOString()).toBe(next);
    await advanceTo('2026-11-02T08:01:00Z');
    expect(times).toEqual([]);
    // Skip the idle months without dispatching hundreds of thousands of heartbeat timers.
    vi.setSystemTime(new Date(next).getTime() - 30_000);
    await advanceTo(next);
    expect(times).toEqual([next]);
    expect(run).toHaveBeenCalledExactlyOnceWith(record);
  },
);

test.each([
  { timezone: undefined, expected: '2026-03-29T06:30:00.000Z' },
  { timezone: 'UTC', expected: '2026-03-29T02:30:00.000Z' },
])('timezone option $timezone takes precedence over environment', async ({ timezone, expected }) => {
  const { cron } = await scheduledCron({
    start: '2026-03-29T00:00:00Z',
    timezone,
    environmentTimezone: 'America/New_York',
  });
  expect(cron().nextRun()?.toISOString()).toBe(expected);
});
