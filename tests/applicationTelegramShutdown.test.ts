import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createTelegramProvider, type TelegramFetch } from '../src/channel/telegram/index.js';
import { startApplication } from '../src/server/bootstrap.js';
import { channelApplication, assertNextOwner } from './applicationChannelShutdownFixture.js';
import { deferred } from './channelsFixture.js';

it('real Telegram poller held in ACK is retained through HTTP disconnect and application shutdown', async () => {
  const ack = deferred<void>();
  const entered = deferred<void>();
  const cancelled = deferred<void>();
  const transport = vi.fn<TelegramFetch>(async (url, options) => {
    if (url.endsWith('/getMe')) return Response.json({ ok: true, result: { id: 123, is_bot: true } });
    if (url.endsWith('/answerCallbackQuery')) {
      entered.resolve();
      await ack.promise;
      return Response.json({ ok: true, result: true });
    }
    if (!url.endsWith('/getUpdates')) throw new Error('Unexpected fixture request');
    options.signal!.addEventListener('abort', () => cancelled.resolve(), { once: true });
    return Response.json({
      ok: true,
      result: [
        {
          update_id: 100,
          callback_query: {
            id: 'fixtureCallback',
            from: { id: 7 },
            data: '/help',
            message: { message_id: 1, chat: { id: -9 } },
          },
        },
      ],
    });
  });
  const provider = createTelegramProvider({ fetch: transport });
  const cursorUpdates: Array<string> = [];
  const start = provider.start.bind(provider);
  vi.spyOn(provider, 'start').mockImplementation((connection, token, sink) =>
    start(connection, token, {
      ...sink,
      updateCursor: (cursor) => {
        cursorUpdates.push(cursor);
        return sink.updateCursor(cursor);
      },
    }),
  );
  const { app, options, marker } = await channelApplication(provider, () => ack.resolve());
  const connection = await app.services.channels.saveIntegration('telegram', 'fixture', ['7']);
  await entered.promise;
  const admittedCursor = app.services.channels.status(connection.id)?.cursor;
  expect(admittedCursor).toBe('101');
  const request = expect(
    fetch(`${app.url}/api/ui/connections/${connection.id}/disconnect`, { method: 'POST' }),
  ).rejects.toThrow();
  await expect.poll(() => app.services.channels.status(connection.id)?.state).toBe('disconnected');
  let closed = false;
  const closing = app.close().then(() => {
    closed = true;
  });
  try {
    await cancelled.promise;
    await request;
    expect(closed).toBe(false);
    expect(app.services.database.sqlite.open).toBe(true);
    expect(existsSync(marker)).toBe(true);
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  } finally {
    ack.resolve();
    await closing;
  }
  expect(existsSync(marker)).toBe(false);
  const next = await assertNextOwner(options);
  const receipt = next.services.database.sqlite
    .prepare<[], { interaction_ack_state: string }>('SELECT interaction_ack_state FROM channel_events')
    .get();
  expect(receipt?.interaction_ack_state).toBe('answered');
  expect(cursorUpdates).toEqual([]);
  expect(transport.mock.calls.filter(([url]) => url.endsWith('/getUpdates'))).toHaveLength(1);
  expect(next.services.channels.status(connection.id)?.cursor).toBe(admittedCursor);
});
