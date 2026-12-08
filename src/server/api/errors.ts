import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { HttpApp, HttpContext } from '../httpLifecycle.ts';

import { SpeechError } from '../../domain/speech/index.ts';
import { BodyError } from '../requestBody.ts';
import { DomainError, ValidationError } from '../../domain/settings/index.ts';
import { BotMessagingError } from '../../domain/botMessages/index.ts';
import { WebhookError } from '../../domain/webhooks/index.ts';
import { ChannelError } from '../../channel/index.ts';

export class ApiError extends Error {
  /**
   * Create an error whose status and message can be sent to API clients.
   * @param status - HTTP response status.
   * @param message - Public error message; must not contain secrets.
   * @returns An API error with the supplied status and message.
   */
  constructor(
    readonly status: ContentfulStatusCode,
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

const sessionErrors = new Map<string, ContentfulStatusCode>(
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
  } as const),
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

function channelMessage(error: ChannelError, c: HttpContext): string {
  if (c.req.routePath === '/api/internal/channel-actions' && error.code === 'unbound_session')
    return 'forbidden_or_stale';

  return channelErrors.has(error.code) ? error.code : 'channel_action_rejected';
}

function channelFailure(error: ChannelError, c: HttpContext) {
  if (error.code === 'idempotency_conflict') return c.json({ error: error.code }, 409);
  if (c.req.routePath?.startsWith('/api/internal/'))
    return c.json({ error: channelMessage(error, c) }, 422);
  if (error.code === 'not_found') return c.json({ error: 'Connection not found' }, 404);

  const conflict = [
    'disconnect_first',
    'already_connected',
    'configuration_or_credential_changed',
    'bot_identity_already_connected',
  ].includes(error.code);

  return c.json({ error: 'Connection change rejected' }, conflict ? 409 : 422);
}

function domainFailure(error: DomainError, c: HttpContext) {
  if (error.code === 'not_found') {
    const resource = c.req.routePath?.includes('/automations')
      ? 'Automation'
      : c.req.routePath?.includes('/agents')
        ? 'Agent'
        : 'Resource';

    return c.json({ error: `${resource} not found` }, 404);
  }

  const messages = {
    invalid_secret: 'Invalid secret',
    not_configured: 'Secret storage is not configured',
    unavailable: 'Service unavailable',
    archived: 'Agent is archived or missing',
  };

  return c.json({ error: messages[error.code] }, 422);
}

function bodyFailure(error: BodyError, c: HttpContext) {
  if (error.statusCode === 400) return c.json({ error: 'Invalid JSON' }, 400);
  if (error.statusCode === 413) return c.json({ error: 'Request body too large' }, 413);
}

function fallback(error: Error, c: HttpContext, reportError: (error: Error) => void) {
  const body = error instanceof BodyError && bodyFailure(error, c);
  if (body) return body;

  const status = sessionErrors.get(error.message);

  if (status) return c.json({ error: error.message }, status);
  if (validationErrors.has(error.message)) return c.json({ error: 'Operation failed' }, 422);

  try {
    reportError(error);
  } catch {
    console.error('API error reporting failed');
  }

  return c.json({ error: 'Operation failed' }, operationalFailure(error) ? 422 : 500);
}

function webhookFailure(error: WebhookError, c: HttpContext) {
  const status = ({ unauthorized: 401, disabled: 403, conflict: 409 } as const)[error.code];

  if (status === 401) c.header('WWW-Authenticate', 'Bearer');

  return c.json({ error: error.message }, status);
}

/**
 * Install API error mapping that hides unexpected failures from clients.
 * @param app - Hono application whose errors are handled.
 * @param reportError - Reporter for unclassified failures; reporter errors are contained.
 * @returns Nothing; installs the scope's error handler.
 */
export function registerErrors(app: HttpApp, reportError: (error: Error) => void): void {
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: error.message }, error.status);
    if (error instanceof WebhookError) return webhookFailure(error, c);
    if (error instanceof SpeechError) {
      const status = { unavailable: 503, cancelled: 408, timeout: 504, provider: 502 } as const;
      return c.json({ error: error.message }, status[error.code]);
    }
    if (error instanceof ValidationError) return c.json({ errors: error.errors }, 422);
    if (error instanceof BotMessagingError) return c.json({ error: error.message }, 422);
    if (error instanceof ChannelError) return channelFailure(error, c);
    if (error instanceof DomainError) return domainFailure(error, c);

    return fallback(error, c, reportError);
  });
}
