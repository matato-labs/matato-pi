import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';

const invalidMessages: Record<string, string> = {
  '/api/internal/message-send': 'invalid_message',
  '/api/internal/message-destinations': 'unsupported_destination_options',
  '/api/internal/channel-actions': 'unsupported_action_or_options',
  '/api/internal/channel-status': 'unsupported_status_options',
  '/api/internal/message-status': 'unsupported_status_options',
};

function field(error: NonNullable<FastifyError['validation']>[number]): string {
  return (
    error.instancePath?.split('/').filter(Boolean)[0] ||
    String(error.params.missingProperty ?? 'body')
  );
}

function botInvalid(error: FastifyError, method: string): string {
  const problem = error.validation![0];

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
 * @param error - Fastify validation failure; bot messaging requires a validation entry.
 * @param request - Request whose route and method determine the error format.
 * @param reply - Reply used to send the validation response.
 * @returns The reply with a 422 error response.
 */
export function invalid(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  const path = request.routeOptions.url ?? '';

  if (path === '/api/internal/bot-messages')
    return reply.code(422).send({ error: botInvalid(error, request.method) });
  if (invalidMessages[path]) return reply.code(422).send({ error: invalidMessages[path] });

  const fields = Object.fromEntries(
    (error.validation ?? []).map((problem) => [field(problem), ['is invalid']]),
  );

  if (path === '/api/sessions' && fields.session_file)
    return reply.code(422).send({ error: 'Invalid session path' });

  return reply.code(422).send({ errors: fields });
}
