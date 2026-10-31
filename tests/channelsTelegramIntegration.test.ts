import { afterEach, expect, it, vi } from 'vitest';

import { createTelegramProvider } from '../src/channel/telegram/index.js';
import type { TelegramFetch } from '../src/channel/telegram/index.js';
import { channelsFixture, deferred } from './channelsFixture.js';

let fixture: ReturnType<typeof channelsFixture> | undefined;

afterEach(async () => {
  await fixture?.close();
});

function pollingTransport() {
  let polled = false;
  const fetch = vi.fn<TelegramFetch>(async (url) => {
    const method = new URL(url).pathname.split('/').at(-1);

    if (method === 'getMe') return Response.json({ ok: true, result: { id: 123, is_bot: true } });
    if (method === 'sendMessage') return Response.json({ ok: true, result: { message_id: 42 } });
    if (method === 'setMessageReaction') return Response.json({ ok: true, result: true });
    if (method !== 'getUpdates') throw new Error('unexpected_test_request');
    if (polled) return Response.json({ ok: true, result: [] });

    polled = true;

    return Response.json({
      ok: true,
      result: [
        {
          update_id: 100,
          message: {
            from: { id: 7 },
            chat: { id: -9 },
            message_id: 1,
            text: 'Question',
          },
        },
      ],
    });
  });

  return fetch;
}

it('replies and forwards scheduled output to the source chat despite an ignored Telegram target', async () => {
  const setup = channelsFixture();

  fixture = setup;

  const fetch = pollingTransport();
  const provider = createTelegramProvider({ fetch });
  const admitted = deferred<void>();

  setup.provider.verify = (token) => provider.verify(token);
  setup.provider.send = (request) => provider.send(request);
  setup.provider.start = (connection, token, sink) =>
    provider.start(connection, token, {
      ...sink,
      receive: async (event) => {
        const saved = await sink.receive(event);

        admitted.resolve();

        return saved;
      },
    });

  const connection = await setup.channels.saveIntegration(
    'telegram',
    'privateCredential',
    ['7'],
    '-999',
  );

  await admitted.promise;
  await setup.channels.flush();

  const event = setup.repository.listEvents()[0];

  expect(event.event_key).toBe('telegram:100');
  expect(setup.channels.status(connection.id)?.cursor).toBe('101');
  expect(setup.submitTurn).toHaveBeenCalledTimes(1);

  setup.turns.set(event.turn_id!, {
    id: event.turn_id!,
    status: 'completed',
    started_at: new Date().toISOString(),
    result: 'Channel reply',
  });

  const turn = {
    id: 'automationRun',
    session_id: setup.repository.getBinding(event.binding_id!)!.session_id!,
    status: 'queued',
    source_kind: 'automation',
    result: null,
  };

  await setup.channels.completeTurn(turn);
  await setup.channels.completeTurn({ ...turn, status: 'completed', result: 'Scheduled output' });
  await setup.channels.flush();

  const destination = (await setup.channels.messageDestinations())[0];
  const sent = await setup.channels.sendMessage(
    'operator',
    'chosen',
    destination,
    'Chosen public answer',
  );

  await setup.channels.tick();

  const messageCalls = fetch.mock.calls.filter(([url]) => url.endsWith('/sendMessage'));

  expect(messageCalls).toHaveLength(3);
  expect(messageCalls.map(([, options]) => JSON.parse(options.body as string))).toEqual(
    expect.arrayContaining([
      { chat_id: '-9', text: 'Channel reply' },
      { chat_id: '-9', text: 'Scheduled output' },
      { chat_id: '-9', text: 'Chosen public answer' },
    ]),
  );
  expect(setup.repository.getDelivery(sent.id)?.parts[0].message_key).toBe('42');
});
