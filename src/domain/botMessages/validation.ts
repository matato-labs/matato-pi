import type {
  BotMessage,
  MessageReceipt,
  MessageStatus,
  MessageStatusParams,
  SendMessageParams,
} from './types.js';

export const live: Array<MessageStatus> = ['queued', 'running', 'waiting'];
export const busy = new Set(['starting', 'working', 'waiting_for_input', 'retrying', 'compacting']);
export const terminal = new Set(['completed', 'failed', 'cancelled', 'uncertain']);
const messageFields = new Set([
  'bot_ids',
  'message',
  'reason',
  'rework',
  'thread',
  'in_my_folder',
  'reply',
  'consult',
  'done_when',
]);

export class BotMessagingError extends Error {
  readonly statusCode = 422;
}
/** The adapter may use this only when no execution could have been admitted. */
export class BotTurnRejectedError extends Error {}
export function reject(reason: string): never {
  throw new BotMessagingError(reason);
}

export function validateMessage(params: SendMessageParams): void {
  if (Object.keys(params).some((key) => !messageFields.has(key))) {
    reject('Unsupported bot messaging option (rooms, teams and approvals are unavailable)');
  }
  if (params.bot_ids.length < 1 || params.bot_ids.length > 4)
    reject('bot_ids must contain 1–4 targets');
  if (!params.message.trim() || [...params.message].length > 4000)
    reject('message must contain 1–4000 characters');
  validateOptions(params);
}

function validateOptions(params: SendMessageParams): void {
  if ([...(params.reason ?? '')].length > 200 || [...(params.done_when ?? '')].length > 1000) {
    reject('Invalid reason or done_when');
  }
  if (!['standing', 'new'].includes(params.thread ?? 'standing')) reject('Invalid thread');
  if (!['resume', 'none'].includes(params.reply ?? 'resume')) reject('Invalid reply');
  if (params.in_my_folder)
    reject('in_my_folder is unsupported; all agents use the configured shared workspace');
}

export function validateStatus(params: MessageStatusParams): void {
  if (Object.keys(params).some((key) => !['id', 'wait_ms'].includes(key)))
    reject('Unsupported status option');
  if (![0, '0'].includes(params.wait_ms ?? 0))
    reject('External-runtime long polling is unsupported');
}

export function receipt(message: BotMessage): MessageReceipt {
  return {
    messageId: message.id,
    outcome: message.status,
    threadId: message.sessionId,
    botId: String(message.recipientId),
    parentId: message.parentId,
    result: message.result,
  };
}

export function content(params: SendMessageParams): string {
  const guidance = params.consult
    ? 'Consultation only: answer from existing knowledge; take no actions. This is guidance, not a sandbox.'
    : 'Execute this message with your own tools and permissions.';
  return `${guidance}\nMessage:\n${params.message}\nDone when: ${params.done_when ?? ''}\n`;
}
