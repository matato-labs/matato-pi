import { expect, test, vi } from 'vitest';

import { channelsFixture } from './channelsFixture.ts';

test('channel records store ISO UTC timestamps with millisecond precision outside UTC', async () => {
  vi.stubEnv('TZ', 'America/New_York');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-07-17T08:34:56.123-04:00'));

  const fixture = channelsFixture();

  try {
    const connection = await fixture.online();

    vi.setSystemTime(new Date('2026-07-17T12:34:56.456Z'));

    const updated = fixture.repository.updateConnection(connection.id, { label: 'Updated' });
    const stored = fixture.database.sqlite
      .prepare<[number], { inserted_at: string; updated_at: string }>(
        'SELECT inserted_at, updated_at FROM channel_connections WHERE id = ?',
      )
      .get(connection.id)!;

    expect(stored).toEqual({
      inserted_at: '2026-07-17T12:34:56.123Z',
      updated_at: '2026-07-17T12:34:56.456Z',
    });
    expect(connection.inserted_at).toBe(stored.inserted_at);
    expect(updated.updated_at).toBe(stored.updated_at);
  } finally {
    await fixture.close();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});
