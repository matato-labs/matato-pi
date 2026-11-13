import { join } from 'node:path';

import { vi } from 'vitest';

import { test as base } from '../fixtures.ts';
import { createChannelBed, discordMessage, telegramUpdate } from '../channels/fixtures.ts';

import { createTransportServer } from './transportServer.ts';

export async function createMediaBed() {
  const transport = await createTransportServer();

  try {
    const bed = await createChannelBed({
      imports: [new URL('./preload.ts', import.meta.url).href],
      environment: { MOCK_MEDIA_URL: transport.url },
    });
    const close = bed.close;

    return Object.assign(bed, {
      transport,
      mediaRoot: join(bed.environment.HOME!, '.config', 'matato-pi-dev', 'channelMedia'),
      async close() {
        try {
          await close();
        } finally {
          await transport.close();
        }
      },
    });
  } catch (error) {
    await transport.close();
    throw error;
  }
}

export type MediaBed = Awaited<ReturnType<typeof createMediaBed>>;

type Asset = ReturnType<MediaBed['transport']['asset']>;

export const test = base.extend<{ mediaBed: MediaBed }>({
  mediaBed: async ({ task: _task }, use) => {
    const bed = await createMediaBed();

    try {
      await use(bed);
    } finally {
      await bed.close();
    }
  },
});

export async function sendMedia(
  bed: MediaBed,
  provider: 'discord' | 'telegram',
  assets: Array<Asset>,
  { id = 1, text = 'Inspect these attachments.' } = {},
): Promise<void> {
  if (provider === 'telegram') {
    bed.provider.telegram.push(
      telegramUpdate(id, {
        text: undefined,
        caption: text,
        photo: assets[0] ? [{ file_id: assets[0].fileId, width: 1, height: 1 }] : [],
        document: assets[1]
          ? {
              file_id: assets[1].fileId,
              file_name: '../../provider-traversal.png',
              mime_type: 'image/png',
            }
          : undefined,
      }),
    );
    return;
  }
  await vi.waitFor(
    () => {
      const gateway = bed.provider.discord.connections.at(-1);

      if (!gateway?.active || !(gateway.identified || gateway.resumed))
        throw new Error('Discord media gateway is not authenticated');
    },
    { timeout: 5000, interval: 25 },
  );
  bed.provider.discord.dispatch(
    'MESSAGE_CREATE',
    discordMessage({
      id: String(id),
      guild_id: null,
      channel_id: '42',
      mentions: [],
      content: text,
      attachments: assets.map((asset) => ({
        id: asset.id,
        url: asset.url,
        filename: '../../provider-traversal.png',
        content_type: 'image/png',
        size: 1,
      })),
    }),
  );
}

export function prompts(bed: MediaBed) {
  return bed.pi
    .commands()
    .filter(
      (command): command is Extract<typeof command, { type: 'prompt' | 'steer' | 'follow_up' }> =>
        command.type === 'prompt',
    );
}
