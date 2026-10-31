import { afterEach, expect, it, vi } from 'vitest';

import { channelTime, channelTimestamp } from '../src/channel/time.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

it('interprets ISO cooldown timestamps as UTC outside the UTC timezone', () => {
  vi.stubEnv('TZ', 'America/New_York');

  expect(channelTime('2026-07-17T12:34:56.123Z')).toBe(Date.parse('2026-07-17T12:34:56.123Z'));
});

it('writes UTC ISO timestamps with millisecond precision outside the UTC timezone', () => {
  vi.stubEnv('TZ', 'America/New_York');

  expect(channelTimestamp(new Date('2026-07-17T08:34:56.123-04:00'))).toBe(
    '2026-07-17T12:34:56.123Z',
  );
});
