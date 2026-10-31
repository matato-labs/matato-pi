import { Cron } from 'croner';
import { expect, onTestFinished, test, vi } from 'vitest';

import { createAutomationRuntime } from '../src/domain/automations/index.js';
import { cronFixture, cronRecord } from './automationCronFixtures.js';

test.each([
  {
    transition: 'gap',
    start: '2026-03-29T00:59:59Z',
    next: '2026-03-29T01:00:00.000Z',
    delay: 1000,
  },
  {
    transition: 'fold',
    start: '2026-10-25T00:29:59Z',
    next: '2026-10-25T00:30:00.000Z',
    delay: 5_401_000,
  },
])(
  'native Berlin $transition executes instead of filtering the occurrence',
  async ({ start, next, delay }) => {
    const { cron, run, onError } = await cronFixture('30 2 * * *', start, [], 'Europe/Berlin');

    expect(cron().nextRun()?.toISOString()).toBe(next);

    await vi.advanceTimersByTimeAsync(delay);

    expect(run).toHaveBeenCalledExactlyOnceWith({ ...cronRecord, schedule: '30 2 * * *' });
    expect(onError).not.toHaveBeenCalled();
  },
);

test('reloading during the fold stops the previous timer and schedules a future occurrence', async () => {
  const schedule = '30 2 * * *';
  const { cron, runtime, save, run, onError } = await cronFixture(
    schedule,
    '2026-10-25T01:00:00Z',
    [],
    'Europe/Berlin',
  );
  const previous = cron();
  const replacement = { ...cronRecord, schedule, user_prompt: 'Reloaded' };

  save([replacement]);
  await runtime.poll();

  expect(previous.isStopped()).toBe(true);
  expect(cron()).not.toBe(previous);

  const next = '2026-10-26T01:30:00.000Z';

  expect(cron().nextRun()?.toISOString()).toBe(next);

  vi.setSystemTime(new Date(next).getTime() - 30_000);
  await vi.advanceTimersByTimeAsync(30_000);

  expect(run).toHaveBeenCalledExactlyOnceWith(replacement);
  expect(onError).not.toHaveBeenCalled();
});

test('a delayed native callback still executes', async () => {
  const { run } = await cronFixture('30 2 * * *', '2026-03-30T00:29:59Z', [], 'Europe/Berlin');

  vi.setSystemTime(new Date('2026-03-30T00:30:06Z'));
  await vi.advanceTimersByTimeAsync(1000);

  expect(run).toHaveBeenCalledOnce();
});

test.each([
  { timezone: undefined, environment: undefined, expected: '2026-01-01T01:30:00.000Z' },
  { timezone: undefined, environment: 'America/New_York', expected: '2026-01-01T01:30:00.000Z' },
  { timezone: 'UTC', environment: 'America/New_York', expected: '2026-01-01T02:30:00.000Z' },
])(
  'timezone option $timezone ignores legacy environment $environment',
  async ({ timezone, environment, expected }) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    vi.stubEnv('WEB_APP_TIME_ZONE', environment);
    vi.stubEnv('TZ', 'Pacific/Honolulu');

    const resume = vi.spyOn(Cron.prototype, 'resume');
    const onError = vi.fn();
    const runtime = createAutomationRuntime({
      load: () => [{ ...cronRecord, schedule: '30 2 * * *' }],
      run: async () => {},
      onError,
      ...(timezone === undefined ? {} : { timezone }),
    });

    onTestFinished(() => {
      runtime.stop();

      expect(vi.getTimerCount()).toBe(0);

      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });
    await runtime.start();

    const cron = resume.mock.contexts[0] as Cron;

    expect(cron.nextRun()?.toISOString()).toBe(expected);
    expect(onError).not.toHaveBeenCalled();
  },
);

test('invalid timezone fails before loading even an empty configuration', () => {
  const load = vi.fn(() => []);

  expect(() =>
    createAutomationRuntime({
      load,
      run: async () => {},
      onError: vi.fn(),
      timezone: 'Invalid/Timezone',
    }),
  ).toThrow(RangeError);
  expect(load).not.toHaveBeenCalled();
});
