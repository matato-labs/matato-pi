import { Cron } from 'croner';
import { expect, test, vi } from 'vitest';
import { validSchedule } from '../src/domain/automations/index.js';
import { normalizeQuantumPattern, quantumCronOptions } from '../src/domain/automations/quantumPattern.js';
import { cronFixture as fixture, cronRecord as record } from './automationCronFixtures.js';
import legacy from './fixtures/legacyCronEdges.json';

// Oracle: installed Crontab 1.2.1 Parser/DateChecker, no Quantum processes or application startup.
// Months cover all 28 combinations of month length (28..31) and final weekday (Mon..Sun).
const fieldDates: Array<(value: number) => Date> = [
  (value) => new Date(Date.UTC(2026, 0, 1, 0, 0, value)),
  (value) => new Date(Date.UTC(2026, 0, 1, 0, value)),
  (value) => new Date(Date.UTC(2026, 0, 1, value)),
  (value) => new Date(Date.UTC(2026, 0, value)),
  (value) => new Date(Date.UTC(2026, value - 1, 1)),
  (value) => new Date(Date.UTC(2026, 0, 4 + value)),
];

const dayRanges = [
  { term: '1-31W', values: Array.from({ length: 31 }, (_, index) => index + 1) },
  { term: '31W-3', values: [1, 2, 3] },
  { term: '31W-1W', values: Array.from({ length: 31 }, (_, index) => index + 1) },
  { term: '1W-31W', values: [] },
  { term: 'L-L', values: [] },
  { term: 'LW-L', values: Array.from({ length: 31 }, (_, index) => index + 1) },
  { term: 'L-LW', values: [] },
  { term: '31W-L', values: Array.from({ length: 31 }, (_, index) => index + 1) },
  { term: 'L-31W', values: [] },
  { term: '1-31W/-2', values: Array.from({ length: 16 }, (_, index) => index * 2 + 1) },
  { term: '1W-31W/-2', values: [] },
  { term: 'L-L/-2', values: [] },
].map(({ term, values }) => ({ field: 'day', index: 3, min: 1, max: 31, schedule: `* * * ${term} * *`, values }));

test.each([...legacy.increments, ...dayRanges])(
  'all finite $field values equal Crontab: $schedule',
  async ({ schedule, index, min, max, values }) => {
    expect(validSchedule(schedule)).toBe(true);
    const { cron, onError } = await fixture(schedule, '2026-01-01T00:00:00Z');
    const scheduled = cron().nextRun() !== null;
    const candidates = Array.from({ length: max - min + 1 }, (_, offset) => offset + min);
    expect(candidates.filter((value) => scheduled && cron().match(fieldDates[index](value)))).toEqual(values);
    expect(onError).not.toHaveBeenCalled();
  },
);

test.each(
  [
    { schedule: '5/80 * * * *', minutes: [5, 65] },
    { schedule: '5/-15 * * * *', minutes: [5, 20, 35, 50, 65] },
    { schedule: '0/80 * * * *', minutes: [0, 60] },
  ].flatMap((entry) => [
    { ...entry, second: '00' },
    { ...entry, schedule: `17 ${entry.schedule}`, second: '17' },
  ]),
)('numeric increments preserve actual next dates and execution: $schedule', async ({ schedule, minutes, second }) => {
  const dates = minutes.map((minute) => new Date(Date.UTC(2026, 0, 1, 0, minute, Number(second))).toISOString());
  const { cron, run, onError } = await fixture(schedule, new Date(new Date(dates[0]).getTime() - 1000).toISOString());
  expect(
    cron()
      .nextRuns(dates.length, new Date('2025-12-31T23:59:59Z'))
      .map((date) => date.toISOString()),
  ).toEqual(dates);
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledExactlyOnceWith({ ...record, schedule });
  expect(cron().nextRun()?.toISOString()).toBe(dates[1]);
  expect(onError).not.toHaveBeenCalled();
});

test.each([
  { schedule: '5/80 * * * * *', expected: [5, 65] },
  { schedule: '5/-15 * * * * *', expected: [5, 20, 35, 50, 65] },
])('six-field increments execute at the legacy seconds: $schedule', async ({ schedule, expected }) => {
  const { run, onError } = await fixture(schedule, '2026-01-01T00:00:04Z');
  const times: Array<number> = [];
  run.mockImplementation(async () => {
    times.push((Date.now() - Date.UTC(2026, 0, 1)) / 1000);
  });
  await vi.advanceTimersByTimeAsync(62_000);
  expect(times).toEqual(expected);
  expect(onError).not.toHaveBeenCalled();
});

test.each(['0 9 */80 * *', '0 9 * */-80 *', '0 9 * * 0-0/80'])(
  'a valid empty field produces no timer or execution: %s',
  async (schedule) => {
    const { cron, run, onError } = await fixture(schedule, '2026-01-01T00:00:00Z');
    expect(validSchedule(schedule)).toBe(true);
    expect(cron().nextRun()).toBeNull();
    expect(vi.getTimerCount()).toBe(1); // Only the configuration watcher.
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(run).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  },
);

test('enabled empty schedules coexist with live jobs; a zero-step reload preserves both old records', async () => {
  const empty = { ...record, id: 2, job_name: 'empty', schedule: '0 9 */80 * *' };
  const { runtime, run, onError, save } = await fixture(record.schedule, '2026-01-01T00:04:59Z', [empty]);
  expect(runtime.names()).toEqual([record.job_name, 'empty']);
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledExactlyOnceWith(record);
  expect(onError).not.toHaveBeenCalled();
  save([
    { ...record, user_prompt: 'Must not replace the old job' },
    { ...empty, enabled: false, schedule: '0 9 */80,5/0 * *' },
  ]);
  await runtime.poll();
  expect(onError).toHaveBeenCalledOnce();
  expect(runtime.names()).toEqual([record.job_name, 'empty']);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenLastCalledWith(record);
});

test.each(
  ['*/0', '5/0', '1-5/0', '5-1/-0', '*/+0', '*/80,5/0'].flatMap((term) =>
    Array.from({ length: 6 }, (_, index) => Array<string>(6).fill('*').with(index, term).join(' ')),
  ),
)('zero increments cannot be hidden in any field or list: %s', (schedule) => {
  expect(validSchedule(schedule)).toBe(false);
});

test.each([
  '* * * */80 invalid *',
  '* * * */80 13 *',
  '* * * */80,32 * *',
  '60/-80 * * * * *',
  '0 9 L-L/0 * *',
  '0 9 1-32W * *',
  '0 9 0W-L * *',
  '0 9 30W/0 * *',
])('an empty increment never bypasses other field validation: %s', (schedule) => {
  expect(validSchedule(schedule)).toBe(false);
});

test.each(legacy.months)('existing 1W..28W next dates match Crontab ($year-$month)', ({ year, month, nearest }) => {
  for (let day = 1; day <= 28; day++) {
    const normalized = normalizeQuantumPattern(`0 9 ${day}W * *`);
    const cron = new Cron(normalized.pattern, { ...quantumCronOptions, timezone: 'UTC' });
    expect(cron.nextRun(new Date(Date.UTC(year, month - 1, 1, 8, 59, 59)))?.toISOString()).toBe(
      new Date(Date.UTC(year, month - 1, nearest[day - 1], 9)).toISOString(),
    );
    cron.stop();
  }
});

const nearestCases = legacy.months.flatMap((month) =>
  [29, 30, 31].flatMap((target) => {
    const days = [15, ...Array.from({ length: month.days - 25 }, (_, index) => index + 26)];
    return days.flatMap((day) => [
      { ...month, target, day, second: '00', suffix: '', expected: day === month.nearest[target - 1] },
      { ...month, target, day, second: '17', suffix: ',15', expected: day === month.nearest[target - 1] || day === 15 },
    ]);
  }),
);

test.each(nearestCases)(
  'clamped $target W$suffix: $year-$month-$day at :$second',
  async ({ year, month, target, day, second, suffix, expected }) => {
    const schedule = `${second === '17' ? '17 ' : ''}0 9 ${target}W${suffix} * *`;
    const due = Date.UTC(year, month - 1, day, 9, 0, Number(second));
    const { run, onError } = await fixture(schedule, new Date(due - 1000).toISOString());
    await vi.advanceTimersByTimeAsync(1000);
    expect(run.mock.calls).toEqual(expected ? [[{ ...record, schedule }]] : []);
    expect(onError).not.toHaveBeenCalled();
  },
);

test.each(
  [15, 26, 27].flatMap((day) => [
    { day, schedule: '0 9 31W,15 * *' },
    { day, schedule: '17 0 9 31W,15 * *' },
  ]),
)('31W list preserves both alternatives on February $day: $schedule', async ({ day, schedule }) => {
  const { run, onError } = await fixture(schedule, new Date(Date.UTC(2026, 1, day, 8, 59, 59)).toISOString());
  await vi.advanceTimersByTimeAsync(19_000);
  expect(run).toHaveBeenCalledTimes(day === 26 ? 0 : 1);
  expect(onError).not.toHaveBeenCalled();
});

test.each(['0 9 31W * *', '17 0 9 31W * *'])(
  '31W retains every month instead of skipping short months: %s',
  async (schedule) => {
    const { cron } = await fixture(schedule, '2026-02-01T00:00:00Z');
    const second = schedule.startsWith('17 ') ? '17' : '00';
    expect(
      cron()
        .nextRuns(4)
        .map((date) => date.toISOString()),
    ).toEqual([
      `2026-02-27T09:00:${second}.000Z`,
      `2026-03-31T09:00:${second}.000Z`,
      `2026-04-30T09:00:${second}.000Z`,
      `2026-05-29T09:00:${second}.000Z`,
    ]);
  },
);

test.each([
  { planned: '2026-02-27', delayed: '2026-03-01', expected: 1 },
  { planned: '2026-03-31', delayed: '2027-02-26', expected: 0 },
])('short-month fallback uses planned $planned, not delayed $delayed', async ({ planned, delayed, expected }) => {
  const due = new Date(`${planned}T09:00:00Z`).getTime();
  const { run } = await fixture('0 9 30W * *', new Date(due - 1000).toISOString());
  vi.setSystemTime(new Date(`${delayed}T09:00:00Z`).getTime() - 1000);
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledTimes(expected);
});

test.each([
  { schedule: '0 0 30W * FRI', start: '2026-02-26T09:59:59Z', expected: 1 },
  { schedule: '0 0 30W * MON', start: '2026-02-26T09:59:59Z', expected: 0 },
  { schedule: '0 0 29W,30W,31W * FRI', start: '2026-02-26T09:59:59Z', expected: 1 },
])('clamping uses local dates, preserves AND and avoids overlap: $schedule', async ({ schedule, start, expected }) => {
  const { run, onError } = await fixture(schedule, start, [], 'Pacific/Kiritimati');
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledTimes(expected);
  expect(onError).not.toHaveBeenCalled();
});
