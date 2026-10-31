import { Cron } from 'croner';

import type { Automation } from './types.js';

import { createScheduler, type ScheduleFactory } from './matato/scheduler.js';

import { createWatcher } from './matato/watcher.js';

/**
 * Validate a native five- or six-part Croner expression.
 * @param schedule - The cron expression to validate.
 * @returns Whether Croner accepts the expression.
 */
export function validSchedule(schedule: string): boolean {
  try {
    const job = new Cron(schedule, { paused: true, mode: '5-or-6-parts' });

    job.stop();

    return true;
  } catch {
    return false;
  }
}

export type AutomationRuntimeOptions = {
  /**
   * Load the latest persisted automation records.
   * @returns The records, directly or asynchronously.
   */
  load: () => Array<Automation> | Promise<Array<Automation>>;

  /**
   * Execute one scheduled automation.
   * @param automation - The persisted job record.
   */
  run: (automation: Automation) => Promise<void>;

  /**
   * Report a failed job or configuration reload.
   * @param message - The failure description.
   */
  onError: (message: string) => void;

  /**
   * Notify consumers after schedules change.
   */
  onReload?: () => void;

  /**
   * Supply a fixed timezone or resolve it again on each configuration load.
   * @returns The IANA timezone when a resolver is supplied.
   */
  timezone?: string | (() => string);

  pollMs?: number;

  /**
   * Build an enabled job schedule instead of using the timezone-aware Croner factory.
   * @param pattern - The cron expression.
   * @param run - The asynchronous job callback.
   * @returns The paused schedule.
   * @throws An error if the expression cannot be scheduled.
   */
  createSchedule?: ScheduleFactory;
};

/**
 * Create timezone-aware schedules refreshed from persisted automation records.
 * @param options - The loader, runner, callbacks, and scheduling settings.
 * @returns The runtime start, poll, name lookup, and stop API.
 * @throws RangeError if the initial timezone is invalid.
 */
export function createAutomationRuntime(options: AutomationRuntimeOptions) {
  const getTimezone = () =>
    (typeof options.timezone === 'function' ? options.timezone() : options.timezone) ??
    'Europe/Berlin';
  let timezone = getTimezone();
  // Validate the timezone before touching existing schedules, including an empty configuration.

  new Intl.DateTimeFormat('en', { timeZone: timezone }).format();

  const scheduler = createScheduler({
    run: ({ record }) => options.run(record),
    onError: options.onError,
    createSchedule:
      options.createSchedule ??
      ((pattern, run) => new Cron(pattern, { paused: true, mode: '5-or-6-parts', timezone }, run)),
  });
  const watcher = createWatcher({
    load: async () => {
      const records = await options.load();
      const nextTimezone = getTimezone();

      new Intl.DateTimeFormat('en', { timeZone: nextTimezone }).format();
      timezone = nextTimezone;
      // Validate disabled schedules too so enabling a job cannot introduce invalid cron.

      for (const record of records)
        if (!validSchedule(record.schedule))
          throw new Error(`Invalid schedule for ${record.job_name}: ${record.schedule}`);

      return {
        timezone,
        automations: records.map((record) => ({
          jobName: record.job_name,
          enabled: record.enabled,
          schedule: record.schedule,
          canOverlap: record.can_overlap,
          record,
        })),
      };
    },
    replace: scheduler.replace,
    onError: options.onError,
    onReload: options.onReload ?? (() => {}),
    ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
  });

  return {
    /**
     * Start polling and perform the initial schedule reload.
     */
    start: watcher.start,

    /**
     * Reload changed jobs and timezone, retaining schedules when reload fails.
     */
    poll: watcher.poll,

    /**
     * Read the names of enabled, installed jobs.
     * @returns The scheduled job names.
     */
    names: scheduler.names,

    /**
     * Stop configuration polling and all installed schedules.
     */
    stop() {
      watcher.stop();
      scheduler.stop();
    },
  };
}
