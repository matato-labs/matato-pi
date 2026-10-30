import { Cron } from 'croner';
import type { Automation } from './types.js';
import { createScheduler, type ScheduleFactory } from './matato/scheduler.js';
import { createWatcher } from './matato/watcher.js';
import { createQuantumSchedule } from './quantumSchedule.js';
import { normalizeQuantumPattern, quantumCronOptions } from './quantumPattern.js';

export function validSchedule(schedule: string): boolean {
  try {
    const normalized = normalizeQuantumPattern(schedule);
    for (const pattern of [normalized.pattern, ...normalized.matchGroups.flat().map((matcher) => matcher.pattern)]) {
      const job = new Cron(pattern, { ...quantumCronOptions });
      job.stop();
    }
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
  timezone?: string;
  pollMs?: number;
  createSchedule?: ScheduleFactory;
};

export function createAutomationRuntime(options: AutomationRuntimeOptions) {
  const timezone = options.timezone ?? process.env.WEB_APP_TIME_ZONE ?? 'Europe/Berlin';
  // Validate the timezone before touching existing schedules, including an empty configuration.
  new Intl.DateTimeFormat('en', { timeZone: timezone }).format();
  const scheduler = createScheduler({
    run: ({ record }) => options.run(record),
    onError: options.onError,
    createSchedule: options.createSchedule ?? ((pattern, run) => createQuantumSchedule(pattern, run, timezone)),
  });
  const watcher = createWatcher({
    load: async () => {
      const records = await options.load();
      // The legacy API validates disabled schedules too, unlike the standalone worker loader.
      for (const record of records)
        if (!validSchedule(record.schedule))
          throw new Error(`Invalid schedule for ${record.job_name}: ${record.schedule}`);
      return {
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
