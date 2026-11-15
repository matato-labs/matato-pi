import type { Connection, Provider, SessionRecord } from '../../../src/shared/apiTypes.ts';
import type { TelegramMessage, TelegramUpdate } from '../../../src/channel/telegram/events.ts';
import type { JsonObject } from '../../../src/channel/jsonTypes.ts';
import { vi } from 'vitest';

import { test as base } from '../fixtures.ts';
import { createTestBed } from '../testBed.ts';
import {
  createProviderServer,
  discordToken,
  telegramToken,
  discordBotId,
} from './providerServer.ts';

export async function createChannelBed(
  options: { imports?: Array<string>; environment?: NodeJS.ProcessEnv } = {},
) {
  const provider = await createProviderServer();
  try {
    const bed = await createTestBed(
      {},
      {
        environment: { ...options.environment, MOCK_PROVIDER_URL: provider.url },
        imports: options.imports ?? [new URL('./preload.ts', import.meta.url).href],
      },
    );
    const close = bed.close;
    return Object.assign(bed, {
      provider,
      async close() {
        try {
          await close();
        } finally {
          await provider.close();
        }
      },
    });
  } catch (error) {
    await provider.close();
    throw error;
  }
}

export type ChannelTestBed = Awaited<ReturnType<typeof createChannelBed>>;
export type ChannelConnection = Connection & { agent_id: number; epoch: number };

export const test = base.extend<{ channelBed: ChannelTestBed }>({
  channelBed: async ({ task: _task }, use) => {
    const bed = await createChannelBed();
    try {
      await use(bed);
    } finally {
      await bed.close();
    }
  },
});

export async function connectIntegration(
  bed: ChannelTestBed,
  provider: Provider = 'telegram',
  overrides: { bot_token?: string; allowed_sender_ids?: Array<string> } = {},
): Promise<ChannelConnection> {
  const { connection } = await bed.json<{ connection: ChannelConnection }>('/api/ui/connections', {
    method: 'POST',
    json: {
      provider,
      bot_token: provider === 'telegram' ? telegramToken : discordToken,
      allowed_sender_ids: ['42'],
      ...overrides,
    },
  });
  return connection;
}

export async function conversationFor(bed: ChannelTestBed, connection: ChannelConnection) {
  const { session } = await bed.json<{ session: SessionRecord }>('/api/ui/sessions', {
    method: 'POST',
    json: { agent_id: connection.agent_id },
  });
  return session;
}

export function outgoingMessages(bed: ChannelTestBed, provider: Provider) {
  return bed.provider.requests.filter(
    (request) =>
      request.provider === provider &&
      request.method === 'POST' &&
      (provider === 'telegram'
        ? request.path === '/sendMessage'
        : /^\/channels\/\d+\/messages$/.test(request.path)),
  );
}

export function telegramUpdate(
  updateId = 1,
  message: Partial<TelegramMessage> = {},
): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      from: { id: 42 },
      chat: { id: 42, type: 'private' },
      text: 'Plan a Berlin weekend.',
      ...message,
    },
  };
}

export async function receiveMessage(
  bed: ChannelTestBed,
  provider: Provider,
  { id = 1, channelId = '42', text = 'Plan a Berlin weekend.' } = {},
): Promise<void> {
  if (provider === 'telegram') {
    bed.provider.telegram.push(
      telegramUpdate(id, { chat: { id: Number(channelId), type: 'private' }, text }),
    );
    return;
  }
  await vi.waitFor(
    () => {
      const connection = bed.provider.discord.connections.at(-1);
      if (!connection?.active || !(connection.identified || connection.resumed))
        throw new Error('Discord gateway is not authenticated');
    },
    { timeout: 5000, interval: 25 },
  );
  bed.provider.discord.dispatch(
    'MESSAGE_CREATE',
    discordMessage({
      id: String(id),
      guild_id: null,
      channel_id: channelId,
      content: text,
      mentions: [],
    }),
  );
}

export function discordMessage(overrides: JsonObject = {}): JsonObject {
  return {
    id: '500',
    channel_id: '200',
    guild_id: '300',
    author: { id: '42', bot: false },
    content: `<@${discordBotId}> Plan a Berlin weekend.`,
    mentions: [{ id: discordBotId }],
    ...overrides,
  };
}
