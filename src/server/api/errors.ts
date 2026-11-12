import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { DomainError, ValidationError } from '../../domain/settings/index.ts';
import { BotMessagingError } from '../../domain/botMessages/index.ts';
import { WebhookError } from '../../domain/webhooks/index.ts';
import { ChannelError } from '../../channel/index.ts';

import { invalid } from './validation.ts';

export class ApiError extends Error {
  /**
   * Create an error whose status and message can be sent to API clients.
   * @param status - HTTP response status.
   * @param message - Public error message; must not contain secrets.
   * @returns An API error with the supplied status and message.
   */
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Parse a signed decimal identifier without accepting unsafe integers.
 * @param id - Identifier from a route parameter.
 * @param label - Resource name used in the public error message.
 * @returns The identifier as a safe integer.
 * @throws {ApiError} With status 404 if the identifier is not a safe decimal integer.
 */
export function numericId(id: string, label: string): number {
  if (!/^[+-]?\d+$/.test(id) || !Number.isSafeInteger(Number(id)))
    throw new ApiError(404, `${label} not found`);

  return Number(id);
}

const sessionErrors = new Map(
  Object.entries({
    'Session not found': 404,
    'Turn not found': 404,
    'Turn is no longer queued': 409,
    'Session is referenced by an automation': 409,
    'Delete the automation before deleting its session': 409,
    'Session file is already open': 409,
    'Session is stopping': 409,
    'Bot deletion is in progress': 409,
    'Channel changed during bot deletion': 409,
    'This interaction is no longer pending': 409,
    'Invalid session path': 422,
    'Session file not found': 422,
    'Invalid session metadata': 422,
    'Agent is archived or missing': 422,
    'Name is required': 422,
    'Agent session cannot be externally registered': 422,
    'Session creation rate limit exceeded': 422,
    'Prompt rate limit exceeded': 422,
  }),
);

const validationErrors = new Set([
  'Invalid metadata timestamp',
  'Prompt exceeds 100 KB',
  'Empty turn input',
]);

const operationalErrors = new Set([
  'Pi failed to start',
  'Pi failed to load messages',
  'Pi rejected the request',
  'Pi is stopping',
  'Too many pending Pi commands',
  'Pi command exceeds protocol record budget',
  'Pi command timed out; delivery is uncertain and was not retried',
  'Agent process is unavailable',
  'Runtime could not be stopped; admission remains reserved',
  'Saved transcript is unavailable or invalid. Restore the file before resuming.',
  'Could not load available models',
  'Could not load thinking levels',
]);

function operationalFailure(error: Error): boolean {
  return (
    operationalErrors.has(error.message) ||
    ['Could not start Pi: ', 'Pi command delivery failed: ', 'Pi exited with '].some((prefix) =>
      error.message.startsWith(prefix),
    )
  );
}

const channelErrors = new Set([
  'unsupported_action',
  'unbound_session',
  'forbidden_or_stale',
  'inactive_binding',
]);

function channelMessage(error: ChannelError, request: FastifyRequest): string {
  if (
    request.routeOptions.url === '/api/internal/channel-actions' &&
    error.code === 'unbound_session'
  )
    return 'forbidden_or_stale';

  return channelErrors.has(error.code) ? error.code : 'channel_action_rejected';
}

function channelFailure(error: ChannelError, request: FastifyRequest, reply: FastifyReply) {
  if (error.code === 'idempotency_conflict') return reply.code(409).send({ error: error.code });
  if (request.routeOptions.url?.startsWith('/api/internal/'))
    return reply.code(422).send({ error: channelMessage(error, request) });
  if (error.code === 'not_found') return reply.code(404).send({ error: 'Connection not found' });

  const conflict = [
    'disconnect_first',
    'already_connected',
    'configuration_or_credential_changed',
    'bot_identity_already_connected',
  ].includes(error.code);

  return reply.code(conflict ? 409 : 422).send({ error: 'Connection change rejected' });
}

function domainFailure(error: DomainError, request: FastifyRequest, reply: FastifyReply) {
  if (error.code === 'not_found') {
    const resource = request.routeOptions.url?.includes('/automations')
      ? 'Automation'
      : request.routeOptions.url?.includes('/agents')
        ? 'Agent'
        : 'Resource';

    return reply.code(404).send({ error: `${resource} not found` });
  }

  const messages = {
    invalid_secret: 'Invalid secret',
    not_configured: 'Secret storage is not configured',
    unavailable: 'Service unavailable',
    archived: 'Agent is archived or missing',
  };

  return reply.code(422).send({ error: messages[error.code] });
}

function fallback(error: FastifyError, reply: FastifyReply, reportError: (error: Error) => void) {
  const status = sessionErrors.get(error.message);

  if (status) return reply.code(status).send({ error: error.message });
  if (validationErrors.has(error.message))
    return reply.code(422).send({ error: 'Operation failed' });
  if (
    error.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
    error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY'
  )
    return reply.code(400).send({ error: 'Invalid JSON' });
  if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE')
    return reply.code(413).send({ error: 'Request body too large' });

  try {
    reportError(error);
  } catch {
    console.error('API error reporting failed');
  }

  return reply.code(operationalFailure(error) ? 422 : 500).send({ error: 'Operation failed' });
}

function webhookFailure(error: WebhookError, reply: FastifyReply) {
  const status = { unauthorized: 401, disabled: 403, conflict: 409 }[error.code];

  if (status === 401) reply.header('WWW-Authenticate', 'Bearer');

  return reply.code(status).send({ error: error.message });
}

/**
 * Install API error mapping that hides unexpected failures from clients.
 * @param app - Fastify scope whose errors are handled.
 * @param reportError - Reporter for unclassified failures; reporter errors are contained.
 * @returns Nothing; installs the scope's error handler.
 */
export function registerErrors(app: FastifyInstance, reportError: (error: Error) => void): void {
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (error instanceof ApiError) return reply.code(error.status).send({ error: error.message });
    if (error instanceof WebhookError) return webhookFailure(error, reply);
    if (error instanceof ValidationError) return reply.code(422).send({ errors: error.errors });
    if (error.validation) return invalid(error, request, reply);
    if (error instanceof BotMessagingError) return reply.code(422).send({ error: error.message });
    if (error instanceof ChannelError) return channelFailure(error, request, reply);
    if (error instanceof DomainError) return domainFailure(error, request, reply);

    return fallback(error, reply, reportError);
  });
}
