import type { CronOptions } from 'croner';

export const quantumCronOptions = {
  paused: true,
  mode: '5-or-6-parts',
  domAndDow: true,
  sloppyRanges: true,
} satisfies CronOptions;

const months = new Map([
  ['JAN', '1'],
  ['FEB', '2'],
  ['MAR', '3'],
  ['APR', '4'],
  ['MAY', '5'],
  ['JUN', '6'],
  ['JUL', '7'],
  ['AUG', '8'],
  ['SEP', '9'],
  ['OCT', '10'],
  ['NOV', '11'],
  ['DEC', '12'],
]);
const weekdays = new Map([
  ['MON', '1'],
  ['TUE', '2'],
  ['WED', '3'],
  ['THU', '4'],
  ['FRI', '5'],
  ['SAT', '6'],
  ['SUN', '7'],
]);
type Bounds = { min: number; max: number; stepMin: number };
const bounds: Array<Bounds> = [
  { min: 0, max: 59, stepMin: 0 },
  { min: 0, max: 59, stepMin: 0 },
  { min: 0, max: 23, stepMin: 0 },
  { min: 1, max: 31, stepMin: 1 },
  { min: 1, max: 12, stepMin: 1 },
  { min: 0, max: 7, stepMin: 1 },
];

function incrementRange(base: string, field: Bounds): { from: number; to: number; anchor: number } {
  if (base === '*') return { from: field.min, to: field.max, anchor: 0 };
  const range = /^(\+?\d+)-(\+?\d+)$/.exec(base);
  const from = Number(range?.[1] ?? base);
  // Crontab tokenizes a negative spelling (-0, -00) as a scalar base, not an open range.
  const to = Number(range?.[2] ?? (base.startsWith('-') ? base : field.max));
  if (Math.min(from, to) < field.min || Math.max(from, to) > field.max)
    throw new Error(`Invalid cron increment base: ${base}`);
  return { from, to, anchor: from };
}

function normalizeIncrement(term: string, field: Bounds): string | null {
  const match = /^(\*|[+-]?\d+|\+?\d+-\+?\d+)\/([+-]?\d+)$/.exec(term);
  if (!match) throw new Error(`Invalid cron increment: ${term}`);
  const step = BigInt(match[2]);
  if (step === 0n) throw new Error('Invalid cron increment: 0');
  const { from, to, anchor } = incrementRange(match[1], field);
  // Expand only a finite field, retaining modulo alignment for negative/oversized steps.
  // Crontab uses ISO Sunday (7), never 0, when applying an increment.
  const values = Array.from({ length: field.max - field.stepMin + 1 }, (_, index) => index + field.stepMin);
  return (
    values
      .filter((value) => {
        const within = from <= to ? value >= from && value <= to : value >= from || value <= to;
        return within && BigInt(value - anchor) % step === 0n;
      })
      .join(',') || null
  );
}

function normalizeRange(term: string, field: Bounds): string {
  const match = /^(\+?\d+)-(\+?\d+)$/.exec(term);
  if (!match) return term;
  const from = Number(match[1]);
  const to = Number(match[2]);
  if (Math.min(from, to) < field.min || Math.max(from, to) > field.max) throw new Error(`Invalid cron range: ${term}`);
  return from <= to ? `${from}-${to}` : `${from}-${field.max},${field.min}-${to}`;
}

function normalizeTerm(term: string, field: Bounds): string | null {
  if (!term) throw new Error(`Invalid cron term: ${term}`);
  if (term.includes('/')) return normalizeIncrement(term, field);
  if (/^[+-]?\d+$/.test(term)) return String(Number(term));
  return normalizeRange(term, field);
}

function dayBound(token: string): number {
  // Erlang orders numbers < :L < {:W, number} < {:W, :L}; these are bounds, not dates.
  if (token === 'L') return 32;
  if (token === 'LW') return 64;
  const nearest = /^(\+?\d+)W$/.exec(token);
  const value = Number(nearest?.[1] ?? token);
  if (value < 1 || value > 31) throw new Error(`Invalid cron day bound: ${token}`);
  return nearest ? 32 + value : value;
}

function normalizeDayRange(term: string): string | null {
  const match = /^(\+?\d+W?|LW?)-(\+?\d+W?|LW?)(?:\/([+-]?\d+))?$/.exec(term);
  if (!match) return term;
  const from = dayBound(match[1]);
  const to = dayBound(match[2]);
  const step = match[3] === undefined ? 1n : BigInt(match[3]);
  if (step === 0n) throw new Error('Invalid cron increment: 0');
  const values = Array.from({ length: 31 }, (_, index) => index + 1).filter((value) =>
    from <= to ? value >= from && value <= to : value >= from || value <= to,
  );
  if (values.length && from > 31 && match[3] !== undefined)
    throw new Error(`Legacy cron arithmetic has a nonnumeric bound: ${term}`);
  return values.filter((value) => BigInt(value - from) % step === 0n).join(',') || null;
}

function normalizeDayTerm(term: string): string | null {
  const nearest = /^\+?(\d+)W$/.exec(term);
  if (nearest) return Number(nearest[1]) === 31 ? 'LW' : `${Number(nearest[1])}W`;
  return normalizeDayRange(term);
}

type WeekdayBound = {
  kind: 'number' | 'last' | 'nth';
  day: number;
  position: bigint;
};

function weekdayBound(token: string): WeekdayBound {
  const match = /^([+-]?\d+)(L|#(\d+))?$/.exec(token);
  if (!match) throw new Error(`Invalid weekday: ${token}`);
  const day = Number(match[1]);
  if (day < 0 || day > 7) throw new Error(`Invalid weekday: ${token}`);
  if (match[2] === 'L') return { kind: 'last', day, position: 0n };
  if (match[3] !== undefined) return { kind: 'nth', day, position: BigInt(match[3]) };
  return { kind: 'number', day, position: 0n };
}

function weekdayBoundKey(value: WeekdayBound): Array<bigint> {
  // Erlang compares tuple arity before its elements: number < {:L, day} < {:#, day, n}.
  const ranks = { number: 0n, last: 1n, nth: 2n };
  return [ranks[value.kind], BigInt(value.day), value.position];
}

function wrappedWeekdayRange(from: WeekdayBound, to: WeekdayBound): boolean {
  const end = weekdayBoundKey(to);
  const difference =
    weekdayBoundKey(from)
      .map((value, index) => value - end[index])
      .find((value) => value !== 0n) ?? 0n;
  return difference > 0n;
}

function weekdayRangeValues(from: WeekdayBound, to: WeekdayBound, stepped: boolean): Array<number> {
  const wraps = wrappedWeekdayRange(from, to);
  const minimum = stepped ? 1 : 0;
  return Array.from({ length: 8 - minimum }, (_, index) => index + minimum).filter((value) => {
    const lower = from.kind === 'number' && value >= from.day;
    const upper = to.kind !== 'number' || value <= to.day;
    return wraps ? lower || upper : lower && upper;
  });
}

function normalizeWeekdayRange(term: string, match: RegExpExecArray): string | null {
  const from = weekdayBound(match[1]);
  const to = weekdayBound(match[2]);
  const step = match[3] === undefined ? 1n : BigInt(match[3]);
  if (step === 0n) throw new Error('Invalid cron increment: 0');
  const values = weekdayRangeValues(from, to, match[3] !== undefined);
  if (values.length && from.kind !== 'number' && match[3] !== undefined)
    throw new Error(`Legacy cron arithmetic has a nonnumeric bound: ${term}`);
  return values.filter((value) => BigInt(value - from.day) % step === 0n).join(',') || null;
}

function negativeZeroNth(term: string, match: RegExpExecArray): string | null {
  const position = BigInt(match[1]);
  const step = BigInt(match[2]);
  if (step === 0n) throw new Error('Invalid cron increment: 0');
  // The negative spelling keeps the modifier as a scalar base in Crontab's parser.
  if (position !== 0n || firstDayField(term) === '') return null;
  return `-0#0/${step}`;
}

function canonicalWeekdayModifier(value: WeekdayBound): string | null {
  if (value.kind === 'last') {
    if (value.day === 0) throw new Error('Legacy weekday 0L never terminates');
    return `${value.day}L`;
  }
  if (value.position === 0n) return `${value.day}#0`;
  if (value.day === 0 || value.position > 5n) return null;
  return `${value.day}#${value.position}`;
}

function normalizeWeekdayTerm(term: string): string | null {
  const negativeNth = /^-0+#(\d+)\/([+-]?\d+)$/.exec(term);
  if (negativeNth) return negativeZeroNth(term, negativeNth);
  const range = /^(\+?\d+(?:L|#\d+)?)-(\+?\d+(?:L|#\d+)?)(?:\/([+-]?\d+))?$/.exec(term);
  if (range) return normalizeWeekdayRange(term, range);
  const modifier = /^([+-]?\d+)(L|#\d+)$/.exec(term);
  if (!modifier) {
    if (/[L#]/.test(term)) throw new Error(`Invalid legacy weekday modifier: ${term}`);
    return normalizeTerm(term, bounds[5]);
  }
  return canonicalWeekdayModifier(weekdayBound(term));
}

function firstDayField(term: string): string {
  const increment = /^-0+#0+\/([+-]?\d+)$/.exec(term);
  const days = Array.from({ length: 7 }, (_, index) => index + 1);
  if (increment) return days.filter((day) => BigInt(day) % BigInt(increment[1]) === 0n).join(',');
  const excluded = Number(term.split('#')[0]);
  return days.filter((day) => day !== excluded).join(',');
}

function weekdayAlternatives(field: string): {
  field: string;
  alternatives: Array<{ field: string; firstDay?: boolean }>;
} {
  const terms = field.split(',');
  const firstDay = terms.filter((term) => /#0(?:\/|$)/.test(term));
  if (!firstDay.length) return { field, alternatives: [] };
  const rest = terms.filter((term) => !firstDay.includes(term)).join(',');
  const alternatives = firstDay.map((term) => ({ field: firstDayField(term), firstDay: true }));
  return { field: '*', alternatives: [...(rest ? [{ field: rest }] : []), ...alternatives] };
}

function normalizeField(value: string, index: number): string {
  const names = index === 4 ? months : weekdays;
  const named =
    index >= 4
      ? value.replace(
          /(^|[,-])([a-z]{3})(?=$|[,\-/#]|L)/gi,
          (_match, prefix: string, name: string) => `${prefix}${names.get(name.toUpperCase()) ?? name}`,
        )
      : value;
  const fixed =
    index >= 4
      ? named.replace(/(^|[,-])L(?=$|[,\-/])/g, (_match, prefix: string) => `${prefix}${bounds[index].max}`)
      : named;
  return fixed
    .split(',')
    .map((term) => {
      if (/[a-z]/i.test(term.replace(/[LW]/g, ''))) throw new Error(`Invalid cron name or modifier: ${term}`);
      if (index === 5) return normalizeWeekdayTerm(term);
      const normalized = index === 3 ? normalizeDayTerm(term) : term;
      if (normalized === null) return null;
      if (/[LW]/.test(normalized) && !(index === 3 && /^(L|LW|\d+W)$/.test(normalized)))
        throw new Error(`Invalid legacy day modifier: ${term}`);
      return normalizeTerm(normalized, bounds[index]);
    })
    .filter((term) => term !== null)
    .join(',');
}

function normalizePattern(pattern: string): Array<string> | Date {
  const alias = pattern.toLowerCase();
  if (alias === '@reboot') return new Date();
  if (alias === '@minutely') return ['0', '*', '*', '*', '*', '*'];
  if (alias === '@secondly') return ['*', '*', '*', '*', '*', '*'];
  if (pattern.startsWith('@')) return [pattern];
  const parts = pattern.trim().split(/\s+/);
  // Leave malformed field counts to Croner; never drop a field to make a pattern valid.
  if (parts.length !== 5 && parts.length !== 6) return [pattern];
  if (parts.length === 5) parts.unshift('0');
  return parts.map(normalizeField);
}

export type QuantumMatcher = { pattern: string; beforeDay?: number; firstDay?: boolean };

function dayAlternatives(parts: Array<string>): { pattern: string; matchers: Array<QuantumMatcher> } {
  const days = parts[3]?.split(',') ?? [];
  const last = days.includes('LW');
  const missingDay = days.includes('29W') || days.includes('30W');
  if (!last && !missingDay) return { pattern: parts.join(' '), matchers: [] };
  const rest = days.filter((day) => day !== 'LW').join(',');
  const lastWeekday = parts.with(3, 'LW').join(' ');
  if (!rest) return { pattern: lastWeekday, matchers: [] };
  // February can end on Sunday: its last weekday is the 26th, never earlier.
  const beforeDay = days.includes('30W') ? 30 : 29;
  return {
    pattern: parts.with(3, `26-31,${rest}`).join(' '),
    matchers: [
      { pattern: lastWeekday, beforeDay: last ? undefined : beforeDay },
      { pattern: parts.with(3, rest).join(' ') },
    ],
  };
}

function matcherGroups(parts: Array<string>): { pattern: string; matchGroups: Array<Array<QuantumMatcher>> } {
  if (parts.length !== 6) return { pattern: parts.join(' '), matchGroups: [] };
  const weekday = weekdayAlternatives(parts[5]);
  const days = dayAlternatives(parts.with(5, weekday.field));
  const firstOnly = weekday.alternatives.length > 0 && weekday.alternatives.every((rule) => rule.firstDay);
  const base = days.pattern.split(' ');
  const candidates = firstOnly ? base.with(3, '1') : base;
  const weekdays = weekday.alternatives.map(({ field, firstDay }) => ({
    pattern: candidates.with(5, field).join(' '),
    firstDay,
  }));
  const dayMatchers = days.matchers.length || !firstOnly ? days.matchers : [{ pattern: days.pattern }];
  return { pattern: candidates.join(' '), matchGroups: [dayMatchers, weekdays].filter((group) => group.length > 0) };
}

export function normalizeQuantumPattern(pattern: string): {
  pattern: string | Date;
  matchGroups: Array<Array<QuantumMatcher>>;
  never: boolean;
} {
  const normalized = normalizePattern(pattern);
  if (normalized instanceof Date) return { pattern: normalized, matchGroups: [], never: false };
  // An empty finite field has no occurrences; still let Croner validate every other field.
  const never = normalized.includes('');
  return { ...matcherGroups(normalized.map((field) => field || '*')), never };
}
