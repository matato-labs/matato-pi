import { Cron } from 'croner';

import type { ScheduledAutomation as Automation } from './types.ts';

export type Schedule = {
  /**
   * Stop this schedule.
   */
  stop: () => void;

  /**
   * Activate this paused schedule.
   */
  resume: () => void;
};

/**
 * Build a paused cron schedule.
 * @param pattern - The cron expression.
 * @param run - The asynchronous callback to run on each trigger.
 * @returns The paused schedule.
 * @throws An error if the pattern cannot be scheduled.
 */
export type ScheduleFactory = (pattern: string, run: () => Promise<void>) => Schedule;

export type SchedulerOptions = {
  /**
   * Execute a scheduled job.
   * @param automation - The job configuration and persisted record.
   */
  run: (automation: Automation) => Promise<void>;

  /**
   * Report an execution failure.
   * @param message - The failure description.
   */
  onError: (message: string) => void;

  /**
   * Build a paused schedule for an enabled job.
   * @param pattern - The cron expression.
   * @param run - The asynchronous job callback.
   * @returns The paused schedule.
   * @throws An error if the expression cannot be scheduled.
   */
  createSchedule?: ScheduleFactory;
};

const createSchedule: ScheduleFactory = (pattern, run) =>
  new Cron(pattern, { paused: true, mode: '5-or-6-parts' }, run);

function buildSchedules(
  automations: Array<Automation>,
  factory: ScheduleFactory,
  run: (automation: Automation) => Promise<void>,
): Map<string, Schedule> {
  const names = new Set<string>();
  const schedules = new Map<string, Schedule>();

  try {
    for (const automation of automations) {
      if (names.has(automation.jobName))
        throw new Error(`Duplicate jobName: ${automation.jobName}`);

      names.add(automation.jobName);
      if (!automation.enabled) continue;

      if (automation.monitor)
        throw new Error(
          `Job ${automation.jobName}: monitor is not supported by the standalone worker`,
        );

      schedules.set(
        automation.jobName,
        factory(automation.schedule, () => run(automation)),
      );
    }
  } catch (error) {
    for (const schedule of schedules.values()) schedule.stop();

    throw error;
  }

  return schedules;
}

/**
 * Create replaceable job schedules with per-job overlap protection.
 * @param options - The runner, error callback, and optional schedule factory.
 * @returns The scheduler control API.
 */
export function createScheduler(options: SchedulerOptions): {
  /**
   * Build replacement schedules before stopping the current schedules.
   * @param automations - The complete replacement job configuration.
   * @throws An error for duplicate names, enabled monitors, or invalid schedules.
   */
  replace: (automations: Array<Automation>) => void;

  /**
   * Stop all schedules and prevent later execution or replacement.
   */
  stop: () => void;

  /**
   * Read the currently installed job names.
   * @returns The scheduled job names.
   */
  names: () => Array<string>;
} {
  let schedules = new Map<string, Schedule>();
  const activeJobs = new Map<string, number>();
  let stopped = false;
  const run = async (automation: Automation): Promise<void> => {
    if (stopped) return;

    const name = automation.jobName;

    if (!automation.canOverlap && activeJobs.has(name)) return;

    activeJobs.set(name, (activeJobs.get(name) ?? 0) + 1);

    try {
      await options.run(automation);
    } catch (error) {
      options.onError(`Job failed: ${name}: ${String(error)}`);
    } finally {
      const remaining = (activeJobs.get(name) ?? 1) - 1;

      if (remaining) activeJobs.set(name, remaining);
      else activeJobs.delete(name);
    }
  };

  return {
    /**
     * Build replacement schedules before stopping the current schedules.
     * @param automations - The complete replacement job configuration.
     * @throws An error for duplicate names, enabled monitors, or invalid schedules.
     */
    replace(automations) {
      if (stopped) return;

      const nextSchedules = buildSchedules(
        automations,
        options.createSchedule ?? createSchedule,
        run,
      );

      for (const schedule of schedules.values()) schedule.stop();

      schedules = nextSchedules;

      for (const schedule of schedules.values()) schedule.resume();
    },

    /**
     * Stop all schedules and prevent later execution or replacement.
     */
    stop() {
      stopped = true;

      for (const schedule of schedules.values()) schedule.stop();

      schedules.clear();
    },

    /**
     * Read the currently installed job names.
     * @returns The scheduled job names.
     */
    names: () => [...schedules.keys()],
  };
}
