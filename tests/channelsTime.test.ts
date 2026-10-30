import { afterEach, expect, it, vi } from 'vitest';
import { channelTime, channelTimestamp } from '../src/channel/time.js';

afterEach(() => {
  vi.unstubAllEnvs();
});
it('interprets adopted Ecto cooldown timestamps as UTC outside the UTC timezone', () => {
  vi.stubEnv('TZ', 'America/New_York');
  expect(channelTime('2026-07-17 12:34:56.123456')).toBe(Date.parse('2026-07-17T12:34:56.123Z'));
  expect(channelTime('2026-07-17T12:34:56.123Z')).toBe(Date.parse('2026-07-17T12:34:56.123Z'));
});
it('writes table datetimes in the existing UTC microsecond format', () => {
  expect(channelTimestamp(new Date('2026-07-17T12:34:56.123Z'))).toBe('2026-07-17 12:34:56.123000');
});
