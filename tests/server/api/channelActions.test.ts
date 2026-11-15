import type { Provider } from '../../../src/shared/apiTypes.ts';
import {
  connectIntegration,
  outgoingMessages,
  receiveMessage,
  test,
} from '../../support/channels/fixtures.ts';

const providers: Array<Provider> = ['telegram', 'discord'];

test.concurrent.for(providers)(
  '%s tools use the active Pi credential and route, deduplicate sends, and reject forged access',
  { timeout: 15_000 },
  async (provider, { channelBed: bed, expect }) => {
    const connection = await connectIntegration(bed, provider);
    const destination = {
      connection_id: connection.id,
      channel_key: '42',
      guild_key: '',
      thread_key: '',
    };
    const send = { destination, request_key: 'trip-update', text: 'An explicit update.' };
    const action = { action: 'send', request_key: 'progress', text: 'A progress update.' };
    bed.pi.configure({
      turns: [
        {
          text: 'The trip is planned.',
          requests: [
            { path: '/api/internal/channel-status' },
            { path: '/api/internal/message-destinations' },
            { path: '/api/internal/channel-actions', method: 'POST', json: action },
            { path: '/api/internal/channel-actions', method: 'POST', json: action },
            { path: '/api/internal/message-send', method: 'POST', json: send },
            { path: '/api/internal/message-send', method: 'POST', json: send },
            {
              path: '/api/internal/message-send',
              method: 'POST',
              json: { ...send, text: 'A conflicting update.' },
            },
            {
              path: '/api/internal/message-send',
              method: 'POST',
              json: {
                ...send,
                request_key: 'forbidden',
                destination: { ...destination, channel_key: '99' },
              },
            },
            {
              path: '/api/internal/channel-actions',
              method: 'POST',
              json: { action: 'delete_channel' },
            },
            {
              path: '/api/internal/channel-status',
              headers: { 'x-matato-pi-session': 'another-session' },
            },
            {
              path: '/api/internal/message-destinations',
              headers: { authorization: 'Bearer forged' },
            },
          ],
        },
      ],
    });

    await receiveMessage(bed, provider);

    await expect
      .poll(() => bed.pi.records().filter((record) => record.type === 'http'), { timeout: 5000 })
      .toHaveLength(11);
    const results = bed.pi.records().filter((record) => record.type === 'http');
    expect(results.map((record) => record.status)).toEqual([
      200, 200, 200, 200, 200, 200, 409, 422, 422, 403, 401,
    ]);
    expect(results[0].body).toMatchObject({ actions: ['status', 'send'], destination });
    expect(results[1].body).toMatchObject({ destinations: [{ ...destination, provider }] });
    expect(results[3].body).toEqual(results[2].body);
    expect(results[5].body).toEqual(results[4].body);
    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 5000 }).toHaveLength(3);
    expect(
      outgoingMessages(bed, provider)
        .map((request) => request.body.text ?? request.body.content)
        .sort(),
    ).toEqual(['A progress update.', 'An explicit update.', 'The trip is planned.'].sort());
  },
);
