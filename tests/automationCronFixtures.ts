import { Cron } from 'croner';
import { expect, onTestFinished, vi } from 'vitest';

import { createAutomationRuntime, type Automation } from '../src/domain/automations/index.js';

export const cronRecord: Automation = {
  id: 1,
  agent_id: 1,
  session_id: 'cronFixture01',
  job_name: 'cronFixture',
  enabled: true,
  schedule: '* * * * *',
  user_prompt: 'Never dispatch to Pi',
  can_overlap: false,
  inserted_at: '',
  updated_at: '',
};

/**
 * Starts a cron runtime under a fake clock with automatic test cleanup.
 * @param schedule - Schedule for the primary job.
 * @param start - Initial clock time accepted by Date.
 * @param additional - Additional jobs loaded by the runtime.
 * @param timezone - Time zone used for schedule evaluation.
 * @returns The runtime, execution mocks, and job controls.
 */
export async function cronFixture(
  schedule: string,
  start: string,
  additional: Array<Automation> = [],
  timezone = 'UTC',
) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(start));

  const resume = vi.spyOn(Cron.prototype, 'resume');
  const run = vi.fn<(job: Automation) => Promise<void>>().mockResolvedValue();
  const onError = vi.fn();
  let records = [{ ...cronRecord, schedule }, ...additional];
  const runtime = createAutomationRuntime({
    load: () => records,
    run,
    onError,
    timezone,
    pollMs: 3_600_000,
  });

  onTestFinished(() => {
    runtime.stop();

    expect(vi.getTimerCount()).toBe(0);

    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const save = (next: Array<Automation>) => {
    records = next;
  };
  const cron = () => {
    const instance = resume.mock.contexts.at(-1);

    expect(instance).toBeInstanceOf(Cron);

    return instance as Cron;
  };

  await runtime.start();

  return { runtime, run, onError, save, cron };
}
