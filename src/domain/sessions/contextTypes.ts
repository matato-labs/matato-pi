export type ChannelContext = {
  platform: 'discord' | 'telegram';
  actorId: string;
  actorType: 'user' | 'bot' | 'chat' | 'unknown';
  audience: 'private' | 'shared' | 'unknown';
  channelId: string;
  guildId?: string;
  threadId?: string;
};

/** Server-owned context, never inferred from prompt text. */
export type HostContext = { origin: string; channel?: ChannelContext };
