import Database from 'better-sqlite3';
import { join } from 'node:path';

import type { Provider } from '../../../src/shared/apiTypes.ts';
import type { JsonValue } from '../../../src/channel/jsonTypes.ts';
import {
  connectIntegration,
  outgoingMessages,
  receiveMessage,
  test,
} from '../../support/channels/fixtures.ts';

test.concurrent('recovery rejects a persisted unsupported operation before transport and still sends text', async ({
  channelBed: bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'A completed reply.' }] });
  const connection = await connectIntegration(bed, 'discord');
  await receiveMessage(bed, 'discord');
  await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
  await bed.cli.stop();
  const database = new Database(
    join(bed.environment.HOME!, '.config', 'matato-pi-dev', 'matato-pi.sqlite3'),
  );

  try {
    database
      .prepare(
        `INSERT INTO channel_deliveries
       (connection_id, binding_id, source_key, purpose, connection_epoch, binding_epoch,
        destination, state, operation, error, parts, current_part, inserted_at, updated_at)
       SELECT connection_id, binding_id, 'legacy-operation', purpose, connection_epoch, binding_epoch,
        destination, 'pending', 'upload', NULL,
        json_set(parts, '$[0].state', 'pending', '$[0].attempts', 0,
         '$[0].message_key', NULL, '$[0].history', json('[]')), 0, inserted_at, updated_at
       FROM channel_deliveries WHERE connection_id = ? AND purpose = 'reply' LIMIT 1`,
      )
      .run(connection.id);

    await bed.restart();
    bed.pi.configure({ turns: [{ text: 'Text still works.' }] });
    const legacy = database.prepare<[], { state: string; error: string }>(
      "SELECT state, error FROM channel_deliveries WHERE source_key = 'legacy-operation'",
    );
    await expect
      .poll(() => legacy.get(), { timeout: 5000 })
      .toEqual({
        state: 'rejected',
        error: 'unsupported_delivery',
      });
    expect(outgoingMessages(bed, 'discord')).toHaveLength(1);
    const untouched = database
      .prepare<[], { parts: string }>(
        "SELECT parts FROM channel_deliveries WHERE source_key = 'legacy-operation'",
      )
      .get()!;
    expect(JSON.parse(untouched.parts)).toMatchObject([
      { state: 'pending', attempts: 0, history: [] },
    ]);

    await receiveMessage(bed, 'discord', { id: 2 });
    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(2);
    expect(outgoingMessages(bed, 'discord')[1].body.content).toBe('Text still works.');
  } finally {
    database.close();
  }
}, 15_000);

const providers: Array<Provider> = ['telegram', 'discord'];
const failures: Array<{ name: string; status: number }> = [
  { name: 'server failure', status: 500 },
  { name: 'credential rejection', status: 401 },
  { name: 'invalid receipt', status: 200 },
];

const cases = providers.flatMap((provider) =>
  failures.map((failure) => ({ provider, ...failure })),
);

test.concurrent.for(cases)(
  '$provider does not replay an ambiguous or rejected reply after $name and restart',
  { timeout: 15_000 },
  async ({ provider, status }, { channelBed: bed, expect }) => {
    bed.pi.configure({ turns: [{ text: 'Do not send this twice.' }] });
    await connectIntegration(bed, provider);
    const path = provider === 'telegram' ? '/sendMessage' : '/channels/42/messages';
    const body: JsonValue =
      provider === 'telegram' ? { ok: true, result: { message_id: -1 } } : { id: 'not-a-valid-id' };
    bed.provider.replyOnce(provider, path, { status, body });

    await receiveMessage(bed, provider);

    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 5000 }).toHaveLength(1);
    await bed.restart();
    bed.pi.configure({ turns: [{ text: 'Another route still works.' }] });
    await receiveMessage(bed, provider, { id: 2, channelId: '43' });

    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 5000 }).toHaveLength(2);
    const requests = outgoingMessages(bed, provider);
    expect(requests[0]).toMatchObject({
      path,
      body: provider === 'telegram' ? { chat_id: '42' } : { content: 'Do not send this twice.' },
    });
    expect(requests[1]).toMatchObject({
      body:
        provider === 'telegram'
          ? { chat_id: '43', text: 'Another route still works.' }
          : { content: 'Another route still works.' },
    });
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(2);
  },
);

test.concurrent.for(providers)(
  '%s retries a rate-limited reply without rerunning the Pi turn',
  { timeout: 15_000 },
  async (provider, { channelBed: bed, expect }) => {
    bed.pi.configure({ turns: [{ text: 'A rate-limited reply.' }] });
    await connectIntegration(bed, provider);
    const path = provider === 'telegram' ? '/sendMessage' : '/channels/42/messages';
    bed.provider.replyOnce(provider, path, {
      status: 429,
      body:
        provider === 'telegram'
          ? { ok: false, parameters: { retry_after: 1 } }
          : { retry_after: 0.1 },
    });

    await receiveMessage(bed, provider);

    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 7000 }).toHaveLength(2);
    const [first, retry] = outgoingMessages(bed, provider);
    expect(retry).toEqual(first);
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(1);
  },
);
