import { expect, test, vi } from 'vitest';

import { validSchedule } from '../src/domain/automations/index.ts';
import { cronFixture, cronRecord } from './automationCronFixtures.ts';

test.each(['*/5 * * * *', '*/10 * * * * *', '0 9 * JAN MON-FRI', '@daily', '0 9 L * *'])(
  'accepts native Croner schedule %s without starting timers',
  (schedule) => {
    const timers = vi.spyOn(globalThis, 'setTimeout');

    try {
      expect(validSchedule(schedule)).toBe(true);
      expect(timers).not.toHaveBeenCalled();
    } finally {
      timers.mockRestore();
    }
  },
);

test.each([
  '',
  'invalid',
  '60 * * * *',
  '* * * *',
  '0 0 9 * * * *',
  '*/0 * * * *',
  '5/15 * * * *',
  '50-10 * * * *',
  '*/80 * * * *',
  '*/-2 * * * *',
  '@reboot',
  '@minutely',
  '@secondly',
])('rejects schedules outside native five/six-field Croner syntax: %s', (schedule) => {
  expect(validSchedule(schedule)).toBe(false);
});

test.each([
  { schedule: '* * * * *', start: '2026-01-01T00:00:59Z', next: '2026-01-01T00:01:00.000Z' },
  { schedule: '*/10 * * * * *', start: '2026-01-01T00:00:09Z', next: '2026-01-01T00:00:10.000Z' },
])(
  'runs native schedule $schedule through Matato without sleeps',
  async ({ schedule, start, next }) => {
    const { run, cron, onError } = await cronFixture(schedule, start);

    expect(run).not.toHaveBeenCalled();
    expect(cron().nextRun()?.toISOString()).toBe(next);

    await vi.advanceTimersByTimeAsync(1000);

    expect(run).toHaveBeenCalledExactlyOnceWith({ ...cronRecord, schedule });
    expect(onError).not.toHaveBeenCalled();
  },
);

test('native DOM/DOW matches either restricted field', async () => {
  const { cron } = await cronFixture('0 9 1 * MON', '2026-11-01T10:00:00Z');

  expect(cron().nextRun()?.toISOString()).toBe('2026-11-02T09:00:00.000Z');
  expect(cron().match(new Date('2026-12-01T09:00:00Z'))).toBe(true);
});

test('invalid disabled schedules retain the active native timer on reload', async () => {
  const { runtime, run, save, cron, onError } = await cronFixture(
    '* * * * *',
    '2026-01-01T00:00:59Z',
  );
  const active = cron();

  save([
    cronRecord,
    { ...cronRecord, id: 2, job_name: 'disabled', enabled: false, schedule: '@reboot' },
  ]);
  await runtime.poll();

  expect(onError).toHaveBeenCalledOnce();
  expect(active.isStopped()).toBe(false);
  expect(runtime.names()).toEqual([cronRecord.job_name]);

  await vi.advanceTimersByTimeAsync(1000);

  expect(run).toHaveBeenCalledExactlyOnceWith(cronRecord);
});
