import { expect, onTestFinished, test, vi } from 'vitest';
import { createAutomationsService, validSchedule } from '../src/domain/automations/index.js';
import { createAutomationsRepository } from '../src/storage/automationsRepository.js';
import { createQuantumSchedule } from '../src/domain/automations/quantumSchedule.js';
import { storageFixture } from './storageFixtures.js';

import { cronRecord as record, cronFixture as fixture } from './automationCronFixtures.js';

// Dates calculated with the installed Crontab 1.2.1 Parser + Scheduler, without starting Quantum.
const occurrences = [
  { pattern: '5/15 * * * *', dates: ['01-01T00:05', '01-01T00:20', '01-01T00:35', '01-01T00:50'] },
  { pattern: '0 9 * L *', dates: ['12-01T09:00', '12-02T09:00', '12-03T09:00', '12-04T09:00'] },
  { pattern: '0 9 * * L', dates: ['01-04T09:00', '01-11T09:00', '01-18T09:00', '01-25T09:00'] },
  { pattern: '0 9 * nov-L *', dates: ['11-01T09:00', '11-02T09:00', '11-03T09:00', '11-04T09:00'] },
  { pattern: '0 9 * L/2 *', dates: ['12-01T09:00', '12-02T09:00', '12-03T09:00', '12-04T09:00'] },
  { pattern: '0 9 * * fri-L/2', dates: ['01-02T09:00', '01-04T09:00', '01-09T09:00', '01-11T09:00'] },
  { pattern: '0 9 * * L/2', dates: ['01-04T09:00', '01-11T09:00', '01-18T09:00', '01-25T09:00'] },
  { pattern: '0 9 * * 7/2', dates: ['01-04T09:00', '01-11T09:00', '01-18T09:00', '01-25T09:00'] },
  { pattern: '0 9 * * sUn/2', dates: ['01-04T09:00', '01-11T09:00', '01-18T09:00', '01-25T09:00'] },
  { pattern: '0 9 * * 5/2', dates: ['01-02T09:00', '01-04T09:00', '01-09T09:00', '01-11T09:00'] },
  { pattern: '0 9 * * 0/2', dates: ['01-01T09:00', '01-03T09:00', '01-06T09:00', '01-08T09:00'] },
  { pattern: '0 9 * * */2', dates: ['01-01T09:00', '01-03T09:00', '01-06T09:00', '01-08T09:00'] },
  { pattern: '0 9 */2 * *', dates: ['01-02T09:00', '01-04T09:00', '01-06T09:00', '01-08T09:00'] },
  { pattern: '0 9 * */2 *', dates: ['02-01T09:00', '02-02T09:00', '02-03T09:00', '02-04T09:00'] },
  { pattern: '0 9 * * L-MON', dates: ['01-04T09:00', '01-05T09:00', '01-11T09:00', '01-12T09:00'] },
  { pattern: '0 9 * * L-MON/2', dates: ['01-04T09:00', '01-05T09:00', '01-11T09:00', '01-12T09:00'] },
  { pattern: '0 9 * * 7L', dates: ['01-25T09:00', '02-22T09:00', '03-29T09:00', '04-26T09:00'] },
  { pattern: '0 9 * * sunL', dates: ['01-25T09:00', '02-22T09:00', '03-29T09:00', '04-26T09:00'] },
  { pattern: '0 9 L * *', dates: ['01-31T09:00', '02-28T09:00', '03-31T09:00', '04-30T09:00'] },
  { pattern: '0 9 L,15 * *', dates: ['01-15T09:00', '01-31T09:00', '02-15T09:00', '02-28T09:00'] },
  { pattern: '0 9 * JAN,L *', dates: ['01-01T09:00', '01-02T09:00', '01-03T09:00', '01-04T09:00'] },
  { pattern: '0 9 1 JUL,L *', dates: ['07-01T09:00', '12-01T09:00'] },
  { pattern: '0 9 1 JAN-L/2 *', dates: ['01-01T09:00', '03-01T09:00', '05-01T09:00', '07-01T09:00'] },
  { pattern: '0 9 * * MON,L', dates: ['01-04T09:00', '01-05T09:00', '01-11T09:00', '01-12T09:00'] },
  { pattern: '0 9 * * 0-7/2', dates: ['01-01T09:00', '01-03T09:00', '01-06T09:00', '01-08T09:00'] },
  { pattern: '0 9 * * 7#2', dates: ['01-11T09:00', '02-08T09:00', '03-08T09:00', '04-12T09:00'] },
  { pattern: '0 9 LW * *', dates: ['01-30T09:00', '02-27T09:00', '03-31T09:00', '04-30T09:00'] },
  { pattern: '0 9 1-L * *', dates: ['01-01T09:00', '01-02T09:00', '01-03T09:00', '01-04T09:00'] },
  { pattern: '0 9 1-L/2 * *', dates: ['01-01T09:00', '01-03T09:00', '01-05T09:00', '01-07T09:00'] },
  { pattern: '0 9 L-3 * *', dates: ['01-01T09:00', '01-02T09:00', '01-03T09:00', '02-01T09:00'] },
  { pattern: '0 9 15,L-3 * *', dates: ['01-01T09:00', '01-02T09:00', '01-03T09:00', '01-15T09:00'] },
  { pattern: '0 9 31-L * *', dates: ['01-31T09:00', '03-31T09:00', '05-31T09:00', '07-31T09:00'] },
  { pattern: '0 9 * * +7L', dates: ['01-25T09:00', '02-22T09:00', '03-29T09:00', '04-26T09:00'] },
  { pattern: '0 9 * * +007L', dates: ['01-25T09:00', '02-22T09:00', '03-29T09:00', '04-26T09:00'] },
  { pattern: '0 9 * * +5#2', dates: ['01-09T09:00', '02-13T09:00', '03-13T09:00', '04-10T09:00'] },
  { pattern: '0 9 +31W * *', dates: ['01-30T09:00', '02-27T09:00', '03-31T09:00', '04-30T09:00'] },
];
const bothPrecisions = occurrences.flatMap(({ pattern, dates }) => [
  { pattern, dates: dates.map((date) => `2026-${date}:00.000Z`) },
  { pattern: `17 ${pattern}`, dates: dates.map((date) => `2026-${date}:17.000Z`) },
]);

test.each(bothPrecisions)('legacy occurrences, matching and execution: $pattern', async ({ pattern, dates }) => {
  expect(validSchedule(pattern)).toBe(true);
  const start = new Date(new Date(dates[0]).getTime() - 1000).toISOString();
  const { cron, run, onError } = await fixture(pattern, start);
  expect(cron().options.sloppyRanges).toBe(true);
  expect(
    cron()
      .nextRuns(dates.length, new Date('2026-01-01T00:00:01Z'))
      .map((date) => date.toISOString()),
  ).toEqual(dates);
  for (const date of dates) expect(cron().match(new Date(date))).toBe(true);
  expect(cron().nextRun()?.toISOString()).toBe(dates[0]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledExactlyOnceWith({ ...record, schedule: pattern });
  expect(cron().nextRun()?.toISOString()).toBe(dates[1]);
  expect(onError).not.toHaveBeenCalled();
});

test('six-field numeric second increments execute every ten seconds, not every second', async () => {
  const pattern = '0/10 * * * * *';
  const { run, onError, cron } = await fixture(pattern, '2026-01-01T00:00:01Z');
  expect(validSchedule(pattern)).toBe(true);
  expect(cron().nextRun()?.toISOString()).toBe('2026-01-01T00:00:10.000Z');
  await vi.advanceTimersByTimeAsync(38_000);
  expect(run).toHaveBeenCalledTimes(3);
  expect(cron().match(new Date('2026-01-01T00:00:35Z'))).toBe(false);
  expect(onError).not.toHaveBeenCalled();
});

test.each([
  { alias: '@yearly', next: '2027-01-01T00:00:00.000Z' },
  { alias: '@annually', next: '2027-01-01T00:00:00.000Z' },
  { alias: '@monthly', next: '2026-02-01T00:00:00.000Z' },
  { alias: '@weekly', next: '2026-01-04T00:00:00.000Z' },
  { alias: '@daily', next: '2026-01-02T00:00:00.000Z' },
  { alias: '@midnight', next: '2026-01-02T00:00:00.000Z' },
  { alias: '@hourly', next: '2026-01-01T01:00:00.000Z' },
  { alias: '@minutely', next: '2026-01-01T00:01:00.000Z' },
  { alias: '@secondly', next: '2026-01-01T00:00:02.000Z' },
])('legacy macro $alias keeps its precision and accepts uppercase', async ({ alias, next }) => {
  expect(validSchedule(alias)).toBe(true);
  const pattern = alias.toUpperCase();
  expect(validSchedule(pattern)).toBe(true);
  const { cron, run, onError } = await fixture(pattern, new Date(new Date(next).getTime() - 1000).toISOString());
  expect(cron().nextRun(new Date('2026-01-01T00:00:01Z'))?.toISOString()).toBe(next);
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledExactlyOnceWith({ ...record, schedule: pattern });
  expect(onError).not.toHaveBeenCalled();
});

test('@reboot runs once per successful addition, not during validation, failed or unchanged reloads', async () => {
  expect(validSchedule('@reboot')).toBe(true);
  const reboot = { ...record, schedule: '@REBOOT' };
  const { runtime, run, save, onError } = await fixture(reboot.schedule, '2026-01-01T00:00:00Z');
  expect(run).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(run).toHaveBeenCalledExactlyOnceWith(reboot);
  await runtime.poll();
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledTimes(1);
  save([reboot, { ...record, id: 2, job_name: 'disabled', enabled: false, schedule: '@reboot' }]);
  await runtime.poll();
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledTimes(2);
  save([reboot, { ...record, id: 2, job_name: 'invalid', enabled: false, schedule: '0 9 * L-13 *' }]);
  await runtime.poll();
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledTimes(2);
  expect(onError).toHaveBeenCalledOnce();
});

test('day-of-month L remains dynamic in leap years', async () => {
  const { cron, run } = await fixture('0 9 L * *', '2028-02-28T09:00:00Z');
  expect(cron().nextRun()?.toISOString()).toBe('2028-02-29T09:00:00.000Z');
  expect(cron().match(new Date('2028-02-28T09:00:00Z'))).toBe(false);
  expect(run).not.toHaveBeenCalled();
});

test('reboot schedules remain inert until activation, and stop cancels even an unstarted job', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-25T01:30:00Z'));
  const run = vi.fn<() => Promise<void>>().mockResolvedValue();
  const schedule = createQuantumSchedule('@reboot', run, 'Europe/Berlin');
  const cancelled = createQuantumSchedule('@REBOOT', run, 'Europe/Berlin');
  onTestFinished(() => {
    schedule.stop();
    cancelled.stop();
    vi.useRealTimers();
  });
  await vi.advanceTimersByTimeAsync(2000);
  expect(run).not.toHaveBeenCalled();
  cancelled.stop();
  cancelled.resume();
  schedule.resume();
  schedule.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(run).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(2000);
  expect(run).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test.each([
  '5/15 * * * *',
  '0/10 * * * * *',
  '@secondly',
  '0 9 * L *',
  '0 9 * * L',
  '0 9 LW,15 * *',
  '17 0 9 LW,15 * *',
  '0 9 1-L * *',
  '17 0 9 1-L * *',
  '0 9 L-3 * *',
  '17 0 9 L-3 * *',
  '5/80 * * * *',
  '5/-15 * * * *',
  '5/80 * * * * *',
  '5/-15 * * * * *',
  '0 9 29W * *',
  '0 9 30W * *',
  '0 9 31W * *',
  '17 0 9 31W,15 * *',
  '0 9 */80 * *',
  '0 9 * */-80 *',
  '0 9 * * 0-0/80',
  '-0/2 * * * *',
  '-00/-02 * * * *',
  '0 -0/2 * * * *',
  '-0/-2 * * * * *',
  '0 9 * * +7L',
  '17 0 9 * * +007L',
  '0 9 * * 1,+005#02',
  '0 9 +031W,15 * *',
  '0 9 * * +5#0',
  '0 9 * * -00#00/-02',
  '0 9 * * +0#2',
])('a disabled legacy schedule does not suppress valid jobs at startup or reload: %s', async (schedule) => {
  const disabled = { ...record, id: 2, job_name: 'disabled', schedule, enabled: false };
  const { runtime, save, run, onError, cron } = await fixture('* * * * *', '2026-01-01T00:04:59Z', [disabled]);
  expect(runtime.names()).toEqual([record.job_name]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledExactlyOnceWith(record);
  const replacement = { ...record, schedule: '0/10 * * * * *' };
  save([replacement, disabled]);
  await runtime.poll();
  expect(runtime.names()).toEqual([record.job_name]);
  const active = cron();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(run).toHaveBeenLastCalledWith(replacement);
  expect(run).toHaveBeenCalledTimes(2);
  expect(onError).not.toHaveBeenCalled();
  save([replacement, { ...disabled, schedule: '0 9 * L-13 *' }]);
  await runtime.poll();
  expect(onError).toHaveBeenCalledOnce();
  expect(active.isStopped()).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(run).toHaveBeenCalledTimes(3);
  expect(run).toHaveBeenLastCalledWith(replacement);
});

test.each([
  '5/15 * * * *',
  '0/10 * * * * *',
  '0 9 * L *',
  '0 9 * * L',
  '@SeCoNdLy',
  '@reboot',
  '0 9 LW,15 * *',
  '17 0 9 LW,15 * *',
  '0 9 1-L * *',
  '17 0 9 1-L * *',
  '0 9 L-3 * *',
  '17 0 9 L-3 * *',
  '5/80 * * * *',
  '5/-15 * * * *',
  '5/80 * * * * *',
  '5/-15 * * * * *',
  '0 9 29W * *',
  '0 9 30W * *',
  '0 9 31W * *',
  '17 0 9 31W,15 * *',
  '0 9 */80 * *',
  '0 9 * */-80 *',
  '0 9 * * 0-0/80',
  '-0/2 * * * *',
  '-00/-02 * * * *',
  '0 -0/2 * * * *',
  '-0/-2 * * * * *',
  '0 9 * * +7L',
  '17 0 9 * * +007L',
  '0 9 * * 1,+005#02',
  '0 9 +031W,15 * *',
  '0 9 * * +5#0',
  '0 9 * * -00#00/-02',
  '0 9 * * +0#2',
])('validation leaves the original database/UI schedule unchanged: %s', (schedule) => {
  const storage = storageFixture();
  const agent = storage.agents.create({ name: 'Cron fixture' });
  const service = createAutomationsService({
    repository: createAutomationsRepository(storage),
    agents: storage.agents,
    sessions: { runAutomation: async () => {} },
  });
  const created = service.create({
    agent_id: agent.id,
    job_name: 'original',
    schedule,
    user_prompt: 'Test only',
    enabled: false,
  });
  expect(created.schedule).toBe(schedule);
  expect(service.get(created.id)?.schedule).toBe(schedule);
  expect(service.update(created.id, { enabled: true }).schedule).toBe(schedule);
  expect(storage.sqlite.prepare('SELECT schedule FROM automations').get()).toEqual({ schedule });
});

test.each([
  'L * * * *',
  '0 L * * *',
  'L * * * * *',
  '0 9 * l *',
  '0 9 * * l',
  '0 9 * * sunl',
  '0 9 * L-13 *',
  '0 9 * 13-L *',
  '0 9 * * L-8',
  '60/2 * * * *',
  '0/0 * * * * *',
  '/15 * * * *',
  '0 9 L,,15 * *',
  '0 9 1L * *',
  '0 9 * JULX *',
  '0 9 * * L extra extra',
  '0 9 * *',
  '@sometimes',
  '0 9 LW,garbage * *',
  '0 9 LW,32 * *',
  '0 9 LW, * *',
  '0 9 LW/2 * *',
  '0 9 0-L * *',
  '0 9 32-L * *',
  '0 9 L-0 * *',
  '0 9 L-32 * *',
])('does not discard invalid fields or accept invalid L modifiers: %s', (pattern) => {
  expect(validSchedule(pattern)).toBe(false);
});

test.each(['0 9 L/2 * *', '0 9 * * 7L/2'])(
  'rejects unsupported compound dynamic L rather than silently scheduling different dates: %s',
  (pattern) => {
    expect(validSchedule(pattern)).toBe(false);
  },
);

// Complete month truth tables from Crontab.DateChecker, including February's earliest LW (26).
const compoundDates = [
  { month: '2026-01', days: 31, expected: [15, 30] },
  { month: '2026-02', days: 28, expected: [15, 27] },
  { month: '2027-02', days: 28, expected: [15, 26] },
  { month: '2028-02', days: 29, expected: [15, 29] },
]
  .flatMap(({ month, days, expected }) =>
    Array.from({ length: days }, (_, index) => ({
      date: `${month}-${String(index + 1).padStart(2, '0')}`,
      expected: expected.includes(index + 1),
    })),
  )
  .flatMap((entry) => [
    { ...entry, pattern: '0 9 LW,15 * *', second: '00' },
    { ...entry, pattern: '17 0 9 LW,15 * *', second: '17' },
  ]);

test.each(compoundDates)(
  'LW union matches Crontab on $date ($pattern)',
  async ({ date, pattern, second, expected }) => {
    const due = new Date(`${date}T09:00:${second}Z`).getTime();
    const { run, onError } = await fixture(pattern, new Date(due - 1000).toISOString());
    await vi.advanceTimersByTimeAsync(1000);
    expect(run.mock.calls).toEqual(expected ? [[{ ...record, schedule: pattern }]] : []);
    expect(onError).not.toHaveBeenCalled();
  },
);

test.each([
  '0 9 LW,30 * *',
  '0 9 30,LW * *',
  '0 9 LW,LW,30 * *',
  '0 9 LW,1-L * *',
  '17 0 9 LW,30 * *',
  '17 0 9 30,LW * *',
  '17 0 9 LW,LW,30 * *',
  '17 0 9 LW,1-L * *',
])('overlapping LW alternatives run only once: %s', async (pattern) => {
  const { run, onError } = await fixture(pattern, '2026-01-30T08:59:59Z');
  await vi.advanceTimersByTimeAsync(19_000);
  expect(run).toHaveBeenCalledExactlyOnceWith({ ...record, schedule: pattern });
  expect(onError).not.toHaveBeenCalled();
});

test.each(
  [
    { date: '2026-01-15', expected: false },
    { date: '2026-01-30', expected: false },
    { date: '2026-06-15', expected: true },
    { date: '2026-08-28', expected: false },
    { date: '2026-08-31', expected: true },
    { date: '2026-11-30', expected: true },
  ].flatMap((entry) => [
    { ...entry, pattern: '0 9 LW,15 * MON', second: '00' },
    { ...entry, pattern: '17 0 9 LW,15 * MON', second: '17' },
  ]),
)('LW union still requires DOM AND DOW on $date ($pattern)', async ({ date, pattern, second, expected }) => {
  const due = new Date(`${date}T09:00:${second}Z`).getTime();
  const { run, onError } = await fixture(pattern, new Date(due - 1000).toISOString());
  await vi.advanceTimersByTimeAsync(1000);
  expect(run.mock.calls).toEqual(expected ? [[{ ...record, schedule: pattern }]] : []);
  expect(onError).not.toHaveBeenCalled();
});

test.each(
  [
    { planned: '2026-01-30', delayed: '2026-01-31', expected: 1 },
    { planned: '2026-01-29', delayed: '2026-01-30', expected: 0 },
  ].flatMap((entry) => [
    { ...entry, pattern: '0 9 LW,15 * *', second: '00' },
    { ...entry, pattern: '17 0 9 LW,15 * *', second: '17' },
  ]),
)(
  'LW filtering uses planned $planned, not delayed $delayed ($pattern)',
  async ({ planned, delayed, pattern, second, expected }) => {
    const due = new Date(`${planned}T09:00:${second}Z`).getTime();
    const { run, onError } = await fixture(pattern, new Date(due - 1000).toISOString());
    vi.setSystemTime(new Date(`${delayed}T09:00:${second}Z`).getTime() - 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(expected);
    expect(onError).not.toHaveBeenCalled();
  },
);

test.each(
  [
    { transition: 'gap', pattern: '30 2 LW,29 * *', start: '2026-03-29T00:59:59Z', end: '2026-03-29T02:00:00Z' },
    { transition: 'fold', pattern: '30 2 LW,25 * *', start: '2026-10-24T23:59:59Z', end: '2026-10-25T02:00:00Z' },
  ].flatMap((entry) => [entry, { ...entry, pattern: `17 ${entry.pattern}` }]),
)('LW union does not bypass the Berlin $transition filter ($pattern)', async ({ pattern, start, end }) => {
  const { run, onError } = await fixture(pattern, start, [], 'Europe/Berlin');
  await vi.advanceTimersByTimeAsync(new Date(end).getTime() - Date.now());
  expect(run).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});
