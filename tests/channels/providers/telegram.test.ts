import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createTelegramProvider,
  normalizeTelegram,
  renderTelegram,
  telegramMedia,
} from '../../../src/channel/telegram/index.js';
import type { TelegramFetch } from '../../../src/channel/telegram/index.js';
import { connection, delivery, json, part, savedEvent, sink } from './fixtures.js';

const signal = new AbortController().signal;

function input(operation = 'send', payload = {}) {
  return {
    connection: connection('telegram'),
    token: 'secret',
    delivery: delivery(operation, { channel_key: '-9', thread_key: '8' }),
    part: part(payload),
    signal,
  };
}

function update(id: number) {
  return {
    update_id: id,
    message: { from: { id: 7 }, chat: { id: -9 }, message_id: id, text: '/status' },
  };
}

describe('Telegram transport, rendering and normalization', () => {
  it('verifies bot identity, sends plain text to exact topic, and sets reactions', async () => {
    const fetch = vi
      .fn<TelegramFetch>()
      .mockResolvedValueOnce(json({ ok: true, result: { id: 123, is_bot: true, username: 'bot' } }))
      .mockResolvedValueOnce(json({ ok: true, result: { message_id: 1 } }))
      .mockResolvedValueOnce(json({ ok: true, result: true }));
    const provider = createTelegramProvider({ fetch });

    expect(await provider.verify('secret')).toEqual({ id: '123', name: 'bot' });
    expect(await provider.send(input('send', { text: '<&hello' }))).toEqual({
      state: 'sent',
      messageKey: '1',
    });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1].body))).toEqual({
      chat_id: '-9',
      message_thread_id: '8',
      text: '<&hello',
    });
    expect(
      await provider.send(input('reaction_set', { emoji: '👍', external_message_key: '1' })),
    ).toEqual({
      state: 'sent',
      messageKey: '1',
    });
    expect(JSON.parse(String(fetch.mock.calls[2]?.[1].body))).toEqual({
      chat_id: '-9',
      message_id: '1',
      reaction: [{ type: 'emoji', emoji: '👍' }],
    });
    expect(fetch.mock.calls[1]?.[1].redirect).toBe('error');
  });

  it('does not retry rate limits, transport ambiguity, invalid receipts, or unsupported uploads', async () => {
    const fetch = vi
      .fn<TelegramFetch>()
      .mockResolvedValueOnce(json({ parameters: { retry_after: 3 } }, 429))
      .mockRejectedValueOnce(new Error('private bot token'))
      .mockResolvedValueOnce(json({ ok: true, result: {} }));
    const provider = createTelegramProvider({ fetch });

    expect(await provider.send(input())).toEqual({ state: 'rateLimited', retryAfterMs: 3000 });
    expect(await provider.send(input())).toEqual({
      state: 'uncertain',
      error: 'transport_failure',
    });
    expect(await provider.send(input())).toEqual({
      state: 'uncertain',
      error: 'invalid_provider_receipt',
    });
    expect(await provider.send(input('upload'))).toMatchObject({ error: 'unsupported_operation' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('Telegram rendering and normalization', () => {
  it('uses authenticated actors, captions, channel identities and token-free callbacks', () => {
    const event = normalizeTelegram({
      update_id: 11,
      message: {
        from: { id: 7 },
        chat: { id: -9 },
        message_id: 22,
        caption: 'caption',
        message_thread_id: 8,
      },
    });

    expect(event).toMatchObject({ actor_key: '7', thread_key: '8', text: 'caption', cursor: '12' });
    expect(
      normalizeTelegram({
        update_id: 12,
        channel_post: {
          sender_chat: { id: -9 },
          from: { id: 99 },
          chat: { id: -9 },
          message_id: 23,
        },
      }),
    ).toMatchObject({ actor_key: '-9' });

    const callback = normalizeTelegram({
      update_id: 13,
      callback_query: {
        id: 'private',
        from: { id: 7 },
        data: '/help',
        message: { from: { id: 99 }, chat: { id: -9 }, message_id: 24 },
      },
    });

    expect(callback).toMatchObject({ actor_key: '7', text: '/help', kind: 'interaction' });
    expect(JSON.stringify(callback)).not.toContain('private');
    expect(
      normalizeTelegram({ update_id: 14, message: { chat: { id: -9 }, message_id: 25 } }),
    ).toBeNull();
  });

  it('projects largest photos, deduplicates documents and retains no provider paths', () => {
    const metadata = telegramMedia({
      chat: { id: -20 },
      message_id: 30,
      media_group_id: 'album',
      photo: [
        { file_id: 'small', width: 10, height: 10 },
        { file_id: 'large', width: 100, height: 100 },
      ],
      animation: { file_id: 'same' },
      document: { file_id: 'same' },
    });

    expect(metadata).toMatchObject({
      media_group_id: 'album',
      attachments: [
        { file_id: 'large', kind: 'photo', channel_id: '-20', message_id: '30' },
        { file_id: 'same', kind: 'animation' },
      ],
    });

    const text = '😀<&'.repeat(2001);
    const parts = renderTelegram(text);

    expect(parts.join('')).toBe(text);
    expect(parts.every((value) => value.length <= 4096)).toBe(true);
    expect(renderTelegram('')).toEqual([]);
  });

  it('bounds getFile metadata and rejects traversal or mismatched identities before downloads', async () => {
    const fetch = vi
      .fn<TelegramFetch>()
      .mockResolvedValueOnce(
        json({
          ok: true,
          result: { file_id: 'file', file_path: 'documents/file.pdf', file_size: 10 },
        }),
      )
      .mockResolvedValueOnce(
        json({ ok: true, result: { file_id: 'file', file_path: '../secret' } }),
      )
      .mockResolvedValueOnce(
        json({ ok: true, result: { file_id: 'other', file_path: 'documents/file.pdf' } }),
      );
    const provider = createTelegramProvider({ fetch });

    expect(await provider.getFile('secret', 'file', signal)).toMatchObject({
      file_path: 'documents/file.pdf',
    });
    await expect(provider.getFile('secret', 'file', signal)).rejects.toThrow(
      'invalid_provider_file',
    );
    await expect(provider.getFile('secret', 'file', signal)).rejects.toThrow(
      'invalid_provider_file',
    );
  });
});

function pollingFixture() {
  const stops: Array<() => Promise<void>> = [];

  beforeEach(() => vi.useFakeTimers());

  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
    vi.useRealTimers();
  });

  return stops;
}

describe('Telegram durable poll offsets', () => {
  const stops = pollingFixture();

  it('stops at admission failure, sorts updates, and persists offsets before the next long poll', async () => {
    const fetch = vi
      .fn<TelegramFetch>()
      .mockImplementation(async () => json({ ok: true, result: [update(101), update(100)] }));
    const receiver = sink();

    vi.mocked(receiver.receive).mockRejectedValueOnce(new Error('storage_busy'));
    stops.push(
      await createTelegramProvider({ fetch }).start(connection('telegram'), 'secret', receiver),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(receiver.receive).toHaveBeenCalledTimes(1);
    expect(receiver.updateCursor).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5000);

    expect(vi.mocked(receiver.receive).mock.calls.map(([event]) => event.event_key)).toEqual([
      'telegram:100',
      'telegram:100',
      'telegram:101',
    ]);
    expect(vi.mocked(receiver.updateCursor).mock.calls).toEqual([['101'], ['102']]);

    await vi.advanceTimersByTimeAsync(1000);

    expect(JSON.parse(String(fetch.mock.calls[2]?.[1].body))).toMatchObject({
      offset: 102,
      timeout: 10,
    });
  });

  it('retries cursor persistence failure without acknowledging a higher offset', async () => {
    const fetch = vi
      .fn<TelegramFetch>()
      .mockImplementation(async () => json({ ok: true, result: [update(100), update(101)] }));
    const receiver = sink();

    vi.mocked(receiver.updateCursor).mockImplementationOnce(() => {
      throw new Error('busy');
    });
    stops.push(
      await createTelegramProvider({ fetch }).start(connection('telegram'), 'secret', receiver),
    );
    await vi.advanceTimersByTimeAsync(5000);

    expect(JSON.parse(String(fetch.mock.calls[1]?.[1].body))).toMatchObject({ offset: 0 });
    expect(vi.mocked(receiver.receive).mock.calls.map(([event]) => event.event_key)).toEqual([
      'telegram:100',
      'telegram:100',
      'telegram:101',
    ]);
  });
});

describe('Telegram durable polling lifecycle', () => {
  const stops = pollingFixture();

  it('routes callback ACK through durable domain reservation, not a direct HTTP bypass', async () => {
    const fetch = vi.fn<TelegramFetch>().mockImplementation(async () =>
      json({
        ok: true,
        result: [
          {
            update_id: 100,
            callback_query: {
              id: 'private',
              from: { id: 7 },
              data: '/help',
              message: { chat: { id: -9 }, message_id: 1 },
            },
          },
        ],
      }),
    );
    const receiver = sink();
    const order: Array<string> = [];

    receiver.receive = vi.fn(async (event) => {
      order.push('persist');

      return savedEvent(event);
    });
    receiver.answerInteraction = vi.fn(async () => {
      order.push('reserveAck');
    });
    stops.push(
      await createTelegramProvider({ fetch }).start(connection('telegram'), 'secret', receiver),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(order).toEqual(['persist', 'reserveAck']);
    expect(receiver.answerInteraction).toHaveBeenCalledWith(
      'private',
      expect.objectContaining({ kind: 'interaction' }),
      'Request accepted. See the conversation for details.',
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

async function checkPollingCadence(stops: Array<() => Promise<void>>, status: number) {
  const fetch = vi
    .fn<TelegramFetch>()
    .mockImplementation(async () => new Response('private detail', { status }));
  const receiver = sink();

  stops.push(
    await createTelegramProvider({ fetch }).start(connection('telegram'), 'secret', receiver),
  );
  await vi.advanceTimersByTimeAsync(0);

  expect(fetch).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(4999);

  expect(fetch).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(1);

  expect(fetch).toHaveBeenCalledTimes(2);

  await vi.advanceTimersByTimeAsync(5000);

  expect(fetch).toHaveBeenCalledTimes(3);
  expect(receiver.failed).not.toHaveBeenCalled();
}

describe('Telegram polling cadence and cancellation', () => {
  const stops = pollingFixture();

  it.each([401, 403, 409, 500])('preserves the five-second retry cadence for HTTP %s', (status) =>
    checkPollingCadence(stops, status),
  );

  it('uses exact provider retry-after then the one-second successful-poll cadence', async () => {
    const fetch = vi
      .fn<TelegramFetch>()
      .mockResolvedValueOnce(json({ ok: false, parameters: { retry_after: 3 } }, 429))
      .mockImplementation(async () => json({ ok: true, result: [] }));

    stops.push(
      await createTelegramProvider({ fetch }).start(connection('telegram'), 'secret', sink()),
    );
    await vi.advanceTimersByTimeAsync(2999);

    expect(fetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);

    expect(fetch).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(999);

    expect(fetch).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);

    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('reports unexpected lifecycle failure without exposing provider or secret details', async () => {
    const receiver = sink();

    vi.mocked(receiver.current).mockRejectedValueOnce(new Error('private token'));
    stops.push(
      await createTelegramProvider({ fetch: async () => new Response() }).start(
        connection('telegram'),
        'secret',
        receiver,
      ),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(receiver.failed).toHaveBeenCalledWith('poller_failure');
  });

  it('resumes stored offset, advances ignored updates and stops promptly during in-flight poll', async () => {
    const receiver = sink();
    const fetch = vi
      .fn<TelegramFetch>()
      .mockResolvedValueOnce(json({ ok: true, result: [{ update_id: 102 }] }))
      .mockImplementation(
        (_url, options) =>
          new Promise((_resolve, reject) =>
            options.signal?.addEventListener('abort', () => reject(new Error('cancelled')), {
              once: true,
            }),
          ),
      );
    const stop = await createTelegramProvider({ fetch }).start(
      { ...connection('telegram'), cursor: '102' },
      'secret',
      receiver,
    );

    stops.push(stop);
    await vi.advanceTimersByTimeAsync(1000);

    expect(receiver.updateCursor).toHaveBeenCalledWith('103');
    expect(receiver.receive).not.toHaveBeenCalled();
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1].body))).toMatchObject({ offset: 103 });

    await stop();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
