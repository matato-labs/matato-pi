import { Cron } from 'croner';
import type { Automation } from './types.js';
import { createScheduler, type ScheduleFactory } from './matato/scheduler.js';
import { createWatcher } from './matato/watcher.js';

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
  load: () => Array<Automation> | Promise<Array<Automation>>;
  run: (automation: Automation) => Promise<void>;
  onError: (message: string) => void;
  onReload?: () => void;
  timezone?: string | (() => string);
  pollMs?: number;
  createSchedule?: ScheduleFactory;
};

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
    start: watcher.start,
    poll: watcher.poll,
    names: scheduler.names,
    stop() {
      watcher.stop();
      scheduler.stop();
    },
  };
}
