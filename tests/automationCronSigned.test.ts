import { expect, onTestFinished, test, vi } from 'vitest';
import { validSchedule } from '../src/domain/automations/index.js';
import { createQuantumSchedule } from '../src/domain/automations/quantumSchedule.js';
import { cronFixture as fixture, cronRecord as record } from './automationCronFixtures.js';
import legacy from './fixtures/legacySignedCron.json';

// Crontab 1.2.1 Parser/DateChecker produced each full 2026 UTC calendar mask in isolation.
const calendars = legacy
  .filter((entry) => entry.status === 'ok')
  .flatMap((entry) => [
    { ...entry, second: 0 },
    { ...entry, pattern: `17 ${entry.pattern}`, second: 17 },
  ]);

test.each(calendars)(
  'signed modifiers execute the exact legacy calendar: $pattern',
  async ({ pattern, mask, second }) => {
    expect(validSchedule(pattern)).toBe(true);
    vi.useFakeTimers();
    let active: ReturnType<typeof createQuantumSchedule> | undefined;
    onTestFinished(() => {
      active?.stop();
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
    });
    const actual: Array<string> = [];
    for (let offset = 0; offset < mask.length; offset++) {
      vi.setSystemTime(Date.UTC(2026, 0, 1 + offset, 9, 0, second) - 1000);
      let executions = 0;
      active = createQuantumSchedule(
        pattern,
        async () => {
          executions++;
        },
        'UTC',
      );
      active.resume();
      await vi.advanceTimersByTimeAsync(1000);
      active.stop();
      actual.push(String(executions));
    }
    expect(actual.join('')).toBe(mask);
  },
);

test.each(legacy.filter((entry) => entry.status !== 'ok'))(
  'keeps legacy $status forms rejected rather than approximating: $pattern',
  ({ pattern }) => {
    expect(validSchedule(pattern)).toBe(false);
  },
);

test.each(['-0/2 * * * *', '-00/-02 * * * *', '0 -0/2 * * * *', '0 -000/+003 * * * *'])(
  'raw negative zero runs at minute zero, not at 00:02: %s',
  async (schedule) => {
    const { cron, run, onError } = await fixture(schedule, '2026-01-01T00:00:01Z');
    expect(
      cron()
        .nextRuns(3)
        .map((date) => date.toISOString()),
    ).toEqual(['2026-01-01T01:00:00.000Z', '2026-01-01T02:00:00.000Z', '2026-01-01T03:00:00.000Z']);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(run).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-01-01T00:59:30Z'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(run).toHaveBeenCalledExactlyOnceWith({ ...record, schedule });
    expect(onError).not.toHaveBeenCalled();
  },
);

test.each(['-0/2 * * * * *', '-00/-02 * * * * *'])(
  'negative zero seconds execute once per minute: %s',
  async (schedule) => {
    const { run, onError } = await fixture(schedule, '2026-01-01T00:00:01Z');
    await vi.advanceTimersByTimeAsync(57_000);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(run).toHaveBeenCalledExactlyOnceWith({ ...record, schedule });
    expect(onError).not.toHaveBeenCalled();
  },
);

test.each(
  ['-0/1', '-0/-1', '-0/2', '-00/-02', '-000/+003'].flatMap((term) =>
    Array.from({ length: 6 }, (_, index) => ({
      pattern: Array<string>(6).fill('*').with(index, term).join(' '),
      valid: index !== 3 && index !== 4,
    })),
  ),
)('negative zero retains the original field bounds: $pattern', ({ pattern, valid }) => {
  expect(validSchedule(pattern)).toBe(valid);
});

test.each(
  ['-0/0', '-00/-00', '-000/+000', '-0-2/2', '0--0/2', '-0#0/0', '5#+2', '5#-2'].flatMap((term) =>
    Array.from({ length: 6 }, (_, index) => Array<string>(6).fill('*').with(index, term).join(' ')),
  ),
)('zero steps and invalid raw signed grammar remain invalid: %s', (pattern) => {
  expect(validSchedule(pattern)).toBe(false);
});

test.each([
  { pattern: '0 9 * * +5#0', planned: '2026-01-01', delayed: '2026-01-02', expected: 1 },
  { pattern: '0 9 * * +5#0,5', planned: '2026-05-02', delayed: '2026-06-01', expected: 0 },
])(
  'first-day predicates use planned $planned, not delayed $delayed',
  async ({ pattern, planned, delayed, expected }) => {
    const due = new Date(`${planned}T09:00:00Z`).getTime();
    const { run, onError } = await fixture(pattern, new Date(due - 1000).toISOString());
    vi.setSystemTime(new Date(`${delayed}T09:00:00Z`).getTime() - 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(expected);
    expect(onError).not.toHaveBeenCalled();
  },
);
