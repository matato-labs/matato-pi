import type { ErrorObject } from 'ajv';
import type { HttpContext } from '../httpLifecycle.ts';

const invalidMessages: Record<string, string> = {
  '/api/internal/message-send': 'invalid_message',
  '/api/internal/message-destinations': 'unsupported_destination_options',
  '/api/internal/channel-actions': 'unsupported_action_or_options',
  '/api/internal/channel-status': 'unsupported_status_options',
  '/api/internal/message-status': 'unsupported_status_options',
};

function field(error: ErrorObject): string {
  return (
    error.instancePath?.split('/').filter(Boolean)[0] ||
    String(error.params.missingProperty ?? 'body')
  );
}

function botInvalid(problem: ErrorObject, method: string): string {
  if (method === 'GET')
    return field(problem) === 'id' ? 'id must be a messageId' : 'Unsupported status option';
  if (problem.keyword === 'additionalProperties')
    return 'Unsupported bot messaging option (rooms, teams and approvals are unavailable)';

  const messages: Record<string, string> = {
    body: 'Expected an object',
    bot_ids: 'bot_ids must contain 1–4 targets',
    message: 'message must contain 1–4000 characters',
    reason: 'Invalid reason or done_when',
    done_when: 'Invalid reason or done_when',
    thread: 'Invalid thread',
    reply: 'Invalid reply',
    rework: 'Invalid boolean option',
    consult: 'Invalid boolean option',
    in_my_folder: 'Invalid boolean option',
  };

  return messages[field(problem)] ?? 'Expected an object';
}

/**
 * Send route-specific validation errors without exposing schema details.
 */
export function invalid(errors: Array<ErrorObject>, c: HttpContext) {
  const path = c.req.routePath;

  if (path === '/api/internal/bot-messages')
    return c.json({ error: botInvalid(errors[0], c.req.method) }, 422);
  if (invalidMessages[path]) return c.json({ error: invalidMessages[path] }, 422);

  const fields = Object.fromEntries(errors.map((problem) => [field(problem), ['is invalid']]));

  if (path === '/api/sessions' && fields.session_file)
    return c.json({ error: 'Invalid session path' }, 422);

  return c.json({ errors: fields }, 422);
}
