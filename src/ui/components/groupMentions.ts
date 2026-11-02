import type { GroupMember } from '../groupsApi.js';

export interface Mention {
  token: string;
  name: string;
  id: number;
}

export function mentionToken(member: GroupMember): string {
  const label = member.name.replace(/[\\[\]()@\r\n]/g, '\\$&');

  return `@[${label}](bot:${member.agent_id})`;
}

/** IDs in complete tokens, not display names, determine routing. */
export function groupMentions(text: string): Array<Mention> {
  return Array.from(text.matchAll(/@\[((?:\\[\s\S]|[^\]\\])*)\]\(bot:(\d+)\)/g), (match) => ({
    token: match[0],
    name: match[1]!.replace(/\\([\s\S])/g, '$1'),
    id: Number(match[2]),
  }));
}

export function groupRecipients(text: string, members: Array<GroupMember>) {
  const mentions = groupMentions(text);
  const rest = mentions.reduce((value, mention) => value.replace(mention.token, ''), text);
  const ids = [...new Set(mentions.map((mention) => mention.id))];
  let error = '';

  if (/(?:^|\s)@(?![a-z0-9._~-]+\/[a-z0-9._~-]+)|@\[/i.test(rest)) {
    error = 'Choose each @mention from the bot picker.';
  } else if (!ids.length) error = 'Mention at least one bot to send a group message.';
  else if (
    ids.some((id) => !members.some((member) => member.agent_id === id && !member.archived_at))
  ) {
    error = 'Only active group members can receive messages. Remove unavailable mentions.';
  }

  return { ids, mentions, error };
}

export function readableMentions(text: string): string {
  return groupMentions(text).reduce(
    (value, mention) => value.replace(mention.token, `@${mention.name}`),
    text,
  );
}
