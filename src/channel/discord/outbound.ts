import { ChannelError } from '../types.ts';

import type { JsonObject } from '../jsonTypes.ts';

import type { ProviderDeliveryRequest } from '../providerTypes.ts';

import { DiscordHttp, discordFailure, snowflake } from './http.ts';

import type { DiscordResult } from './http.ts';

/**
 * Reads a validated artifact for a Discord upload.
 * @param artifact - Persisted artifact descriptor.
 * @param signal - Upload cancellation signal.
 * @returns File bytes, safe filename and content type.
 * @throws {Error} If the artifact cannot be read or validated.
 */
export type ReadDiscordArtifact = (
  artifact: JsonObject,
  signal: AbortSignal,
) => Promise<{ data: Uint8Array; filename: string; contentType: string }>;

interface MessagePayload {
  text?: string;
  external_message_key?: string;
  emoji?: string;
  artifact?: JsonObject;
}

interface Mutation {
  route: string;
  method: string;
  body?: JsonObject | FormData;
}

function textMutation(route: string, operation: string, text: string, id: string): Mutation {
  if ([...text].length > 2000) throw new ChannelError('message_too_long');

  const body: JsonObject = { content: text, allowed_mentions: { parse: [] } };

  if (operation === 'send') {
    if (!text) throw new ChannelError('message_too_long');

    return { route, method: 'POST', body };
  }
  if (!snowflake(id)) throw new ChannelError('invalid_message');

  return { route: `${route}/${id}`, method: 'PATCH', body };
}

function reactionMutation(route: string, operation: string, payload: MessagePayload): Mutation {
  const id = payload.external_message_key ?? '';
  const emoji = payload.emoji ?? '';

  if (!snowflake(id) || !emoji || Buffer.byteLength(emoji) > 128)
    throw new ChannelError('invalid_reaction');

  return {
    route: `${route}/${id}/reactions/${encodeURIComponent(emoji)}/@me`,
    method: operation === 'reaction_add' ? 'PUT' : 'DELETE',
  };
}

async function uploadBody(
  payload: MessagePayload,
  text: string,
  signal: AbortSignal,
  readArtifact?: ReadDiscordArtifact,
): Promise<FormData> {
  if (!payload.artifact || !readArtifact) throw new ChannelError('invalid_artifact');
  if ([...text].length > 2000) throw new ChannelError('message_too_long');

  const artifact = await readArtifact(payload.artifact, signal);
  const invalid =
    !artifact.filename ||
    /[\\/]/.test(artifact.filename) ||
    ['.', '..'].includes(artifact.filename);

  if (invalid || [...artifact.filename].some((char) => char.charCodeAt(0) < 32))
    throw new ChannelError('invalid_artifact');

  const body = new FormData();

  body.set(
    'payload_json',
    JSON.stringify({
      content: text,
      allowed_mentions: { parse: [] },
      attachments: [{ id: 0, filename: artifact.filename }],
    }),
  );
  body.set(
    'files[0]',
    new Blob([new Uint8Array(artifact.data)], { type: artifact.contentType }),
    artifact.filename,
  );

  return body;
}

function messageRoute(destination: JsonObject): string {
  const channel = (destination.thread_key || destination.channel_key || '') as string;

  if (!snowflake(channel)) throw new ChannelError('invalid_destination');

  return `/channels/${channel}/messages`;
}

async function mutation(
  request: ProviderDeliveryRequest,
  readArtifact?: ReadDiscordArtifact,
): Promise<Mutation> {
  const { delivery, part, signal } = request;
  const route = messageRoute(delivery.destination);
  const payload = part.payload as MessagePayload;
  const text = payload.text ?? part.text;

  switch (delivery.operation) {
    case 'send':
    case 'edit':
      return textMutation(route, delivery.operation, text, payload.external_message_key ?? '');
    case 'reaction_add':
    case 'reaction_remove':
      return reactionMutation(route, delivery.operation, payload);
    case 'upload':
      return { route, method: 'POST', body: await uploadBody(payload, text, signal, readArtifact) };
    default:
      throw new ChannelError('unsupported_operation');
  }
}

/**
 * Validates and performs one Discord mutation without retrying uncertain sends.
 * @param http - Bounded Discord HTTP client.
 * @param request - Pinned connection, credential, delivery part and abort signal.
 * @param readArtifact - Optional artifact reader required for uploads.
 * @returns Verified receipt, rate limit, rejection or sanitized uncertainty.
 */
export async function sendDiscord(
  http: DiscordHttp,
  request: ProviderDeliveryRequest,
  readArtifact?: ReadDiscordArtifact,
): Promise<DiscordResult> {
  let call: Mutation;

  try {
    call = await mutation(request, readArtifact);
  } catch (error) {
    return {
      state: 'rejected',
      error: error instanceof ChannelError ? error.code : 'invalid_artifact',
    };
  }

  try {
    const response = await http.request(request.token, call.method, call.route, {
      body: call.body,
      signal: request.signal,
    });

    if (response.status < 200 || response.status >= 300) return discordFailure(response);

    const id = (request.part.payload as MessagePayload).external_message_key ?? '';
    const messageKey = response.body?.id ?? (response.status === 204 ? id : '');

    return snowflake(messageKey)
      ? { state: 'sent', messageKey }
      : { state: 'uncertain', error: 'invalid_provider_receipt' };
  } catch {
    return { state: 'uncertain', error: 'transport_failure' };
  }
}
