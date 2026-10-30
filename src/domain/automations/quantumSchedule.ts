import { Cron, CronDate } from 'croner';
import type { Schedule } from './matato/scheduler.js';
import { normalizeQuantumPattern, quantumCronOptions } from './quantumPattern.js';

function localTimestamp(date: Date, timezone: string): number {
  const local = new CronDate(date, timezone);
  return Date.UTC(local.year, local.month, local.day, local.hour, local.minute, local.second);
}

function ambiguous(date: Date, timezone: string): boolean {
  const instant = date.getTime();
  const local = localTimestamp(date, timezone);
  // Try the offsets on either side of a transition, including non-hour DST changes.
  return [-86_400_000, 86_400_000].some((distance) => {
    const sample = instant + distance;
    const offset = localTimestamp(new Date(sample), timezone) - sample;
    const alternative = local - offset;
    return alternative !== instant && localTimestamp(new Date(alternative), timezone) === local;
  });
}

function matchesAlternative(
  matcher: { cron: Cron; beforeDay?: number; firstDay?: boolean },
  date: Date,
  timezone: string,
): boolean {
  if (!matcher.cron.match(date)) return false;
  if (matcher.beforeDay === undefined && !matcher.firstDay) return true;
  const local = new CronDate(date, timezone);
  if (matcher.firstDay && local.day !== 1) return false;
  const days = new Date(Date.UTC(local.year, local.month + 1, 0)).getUTCDate();
  return matcher.beforeDay === undefined || days < matcher.beforeDay;
}

function rebootSchedule(date: Date, run: () => Promise<void>, timezone: string): Schedule {
  const cron = new Cron(date, { ...quantumCronOptions, timezone, allowPast: true });
  let resumed = false;
  return {
    stop: () => cron.stop(),
    resume() {
      if (resumed || cron.isStopped()) return;
      resumed = true;
      cron.resume();
      cron.schedule(run);
    },
  };
}

export function createQuantumSchedule(pattern: string, run: () => Promise<void>, timezone: string): Schedule {
  const normalized = normalizeQuantumPattern(pattern);
  // Quantum emits @reboot once when a job is added, including a successful replacement.
  if (normalized.pattern instanceof Date) return rebootSchedule(normalized.pattern, run, timezone);
  // No callbacks means no timers: these only match the nearest-weekday/DOM alternatives.
  const matchGroups = normalized.matchGroups.map((group) =>
    group.map(({ pattern: part, beforeDay, firstDay }) => ({
      cron: new Cron(part, { ...quantumCronOptions, timezone }),
      beforeDay,
      firstDay,
    })),
  );
  let planned: Date | null;
  const cron = new Cron(
    normalized.pattern,
    { ...quantumCronOptions, timezone, maxRuns: normalized.never ? 0 : Infinity },
    (job) => {
      const occurrence = planned;
      // Croner starts the next timer from the actual start, even when this callback is late.
      planned = job.nextRun(job.currentRun());
      // Quantum skips gaps and both sides of folds; Croner still owns every timer.
      if (!occurrence || !job.match(occurrence) || ambiguous(occurrence, timezone)) return;
      if (!matchGroups.every((group) => group.some((matcher) => matchesAlternative(matcher, occurrence, timezone))))
        return;
      return run();
    },
  );
  planned = cron.nextRun();
  return cron;
}
