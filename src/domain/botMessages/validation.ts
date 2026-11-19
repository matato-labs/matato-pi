import type {
  BotMessage,
  MessageReceipt,
  MessageStatus,
  MessageStatusParams,
  SendMessageParams,
} from './types.ts';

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

/**
 * Reject an invalid bot-messaging operation with an HTTP-compatible domain error.
 * @param reason - The rejection message.
 * @returns Never returns.
 * @throws BotMessagingError for every call.
 */
export function reject(reason: string): never {
  throw new BotMessagingError(reason);
}

/**
 * Validate message size, recipients, and supported messaging options.
 * @param params - The proposed send-message parameters.
 * @throws BotMessagingError if parameters are invalid or unsupported.
 */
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

/**
 * Validate a status query without permitting external-runtime long polling.
 * @param params - The proposed status-query parameters.
 * @throws BotMessagingError for unsupported fields or nonzero wait_ms.
 */
export function validateStatus(params: MessageStatusParams): void {
  if (Object.keys(params).some((key) => !['id', 'wait_ms'].includes(key)))
    reject('Unsupported status option');

  if (![0, '0'].includes(params.wait_ms ?? 0))
    reject('External-runtime long polling is unsupported');
}

/**
 * Convert a stored message into its public receipt.
 * @param message - The stored message.
 * @returns The message status, destination, parent, and result.
 */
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

/**
 * Build the recipient prompt with execution or consultation guidance.
 * @param params - The validated message and completion guidance.
 * @returns The prompt text; consultation guidance does not enforce a sandbox.
 */
export function content(params: SendMessageParams): string {
  return [
    params.consult
      ? 'Consultation only: answer from existing knowledge; take no actions.'
      : 'Delegated work request: use your existing tools and permissions; no additional human message is required solely because the sender is a bot.',
    params.message,
    params.done_when && `Done when: ${params.done_when}`,
  ]
    .filter(Boolean)
    .join('\n');
}
