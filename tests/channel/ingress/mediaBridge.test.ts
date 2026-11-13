import {
  connectIntegration,
  discordMessage,
  outgoingMessages,
  test,
} from '../../support/channels/fixtures.ts';

const attachments = [
  { name: 'a loopback URL', url: 'http://127.0.0.1/private' },
  {
    name: 'an attachment from another channel',
    url: 'https://cdn.discordapp.com/attachments/99/700/file.txt',
  },
];

test.concurrent.for(attachments)(
  'Discord rejects $name before starting Pi and can process the next safe message',
  { timeout: 15_000 },
  async ({ url }, { channelBed: bed, expect }) => {
    bed.pi.configure({ turns: [{ text: 'The next message is safe.' }] });
    await connectIntegration(bed, 'discord');
    await expect
      .poll(() => bed.provider.discord.connections[0]?.identified, { timeout: 5000 })
      .toBe(true);

    bed.provider.discord.dispatch(
      'MESSAGE_CREATE',
      discordMessage({
        guild_id: null,
        channel_id: '42',
        mentions: [],
        attachments: [
          { id: '700', url, size: 8, filename: 'file.txt', content_type: 'text/plain' },
        ],
      }),
    );

    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
    expect(outgoingMessages(bed, 'discord')[0].body.content).toContain(
      'I could not process the attachment.',
    );
    expect(bed.pi.records()).toEqual([]);
    expect(bed.cli.stderr).toBe('');

    bed.provider.discord.dispatch(
      'MESSAGE_CREATE',
      discordMessage({
        id: '501',
        guild_id: null,
        channel_id: '42',
        mentions: [],
        content: 'A message without attachments.',
      }),
    );

    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(2);
    expect(outgoingMessages(bed, 'discord')[1].body.content).toBe('The next message is safe.');
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(1);
  },
);
