import { telegramBotId, unsupportedRoute } from './providerTypes.ts';

import type { HttpReply, JsonObject, ProviderRequest, TelegramUpdate } from './providerTypes.ts';

function getUpdates(updates: Array<TelegramUpdate>, body: JsonObject): HttpReply {
  const offset = typeof body.offset === 'number' ? body.offset : 0;
  const limit = typeof body.limit === 'number' ? body.limit : 100;

  return {
    status: 200,
    body: {
      ok: true,
      result: updates.filter((update) => update.update_id >= offset).slice(0, limit),
    },
  };
}

export function createTelegramSimulator() {
  const updates: Array<TelegramUpdate> = [];
  let messageId = 10000;

  return {
    push(...incoming: Array<TelegramUpdate>): void {
      updates.push(...structuredClone(incoming));
      updates.sort((left, right) => left.update_id - right.update_id);
    },

    handle(request: ProviderRequest): HttpReply {
      if (request.method !== 'POST') return unsupportedRoute;

      const { path, body } = request;

      switch (path) {
        case '/getMe':
          return {
            status: 200,
            body: {
              ok: true,
              result: {
                id: telegramBotId,
                is_bot: true,
                first_name: 'Test Bot',
                username: 'test_bot',
              },
            },
          };
        case '/getUpdates':
          return getUpdates(updates, body);
        case '/sendMessage':
          return {
            status: 200,
            body: {
              ok: true,
              result: {
                message_id: ++messageId,
                date: Math.floor(Date.now() / 1000),
                chat: { id: Number(body.chat_id), type: 'private' },
                from: { id: telegramBotId, is_bot: true, first_name: 'Test Bot' },
                text: body.text ?? '',
              },
            },
          };
        case '/setMessageReaction':
        case '/answerCallbackQuery':
          return { status: 200, body: { ok: true, result: true } };
        default:
          return unsupportedRoute;
      }
    },
  };
}
