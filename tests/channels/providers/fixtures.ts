import { vi } from 'vitest';

import type { ChannelEvent, NormalizedEvent } from '../../../src/channel/eventTypes.ts';

import type { Connection } from '../../../src/channel/connectionTypes.ts';

import type { Delivery, DeliveryPart } from '../../../src/channel/delivery/records.ts';

import type { JsonObject } from '../../../src/channel/jsonTypes.ts';

import type { ProviderSink } from '../../../src/channel/providerTypes.ts';
import type { DiscordSocket } from '../../../src/channel/discord/index.ts';

/**
 * Builds a connected provider connection.
 * @param provider - Provider to configure.
 * @returns The connection record.
 */
export function connection(provider: 'discord' | 'telegram' = 'discord'): Connection {
  return {
    id: 1,
    provider,
    label: provider,
    secret_ref: 'secret',
    bot_id: '99',
    credential_fingerprint: 'fingerprint',
    enabled: true,
    mode: provider === 'discord' ? 'gateway' : 'polling',
    state: 'connected',
    last_error: null,
    epoch: 1,
    cursor: null,
    next_attempt_at: null,
    agent_id: null,
    allowed_sender_ids: ['7', '8'],
    allowed_destination_ids: [],
    config: {},
    inserted_at: '',
    updated_at: '',
  };
}

/**
 * Builds a pending delivery part.
 * @param payload - Provider-specific message fields.
 * @returns The delivery part.
 */
export function part(payload: JsonObject = {}): DeliveryPart {
  return {
    position: 0,
    text: 'hello',
    payload,
    state: 'pending',
    attempts: 0,
    message_key: null,
    history: [],
    inserted_at: null,
    updated_at: null,
  };
}

/**
 * Builds a pending delivery for a provider operation.
 * @param operation - Provider operation name.
 * @param destination - Channel, guild, and thread identifiers.
 * @returns The delivery record.
 */
export function delivery(
  operation = 'send',
  destination: JsonObject = { channel_key: '20', guild_key: '10', thread_key: '30' },
): Delivery {
  return {
    id: 1,
    connection_id: 1,
    binding_id: 1,
    source_key: 'source',
    purpose: 'message',
    connection_epoch: 1,
    binding_epoch: 1,
    destination,
    state: 'pending',
    operation,
    error: null,
    parts: [],
    current_part: 0,
    inserted_at: '',
    updated_at: '',
  };
}

/**
 * Wraps a normalized event in a pending storage record.
 * @param payload - Normalized provider event.
 * @returns The stored event shape.
 */
export function savedEvent(payload: NormalizedEvent): ChannelEvent {
  return {
    id: 1,
    connection_id: 1,
    binding_id: 1,
    event_key: payload.event_key,
    connection_epoch: 1,
    binding_epoch: 1,
    payload,
    prepared_input: null,
    media_artifacts: {},
    state: 'pending',
    turn_id: null,
    admission_session_id: null,
    interaction_ack_state: null,
    error: null,
    inserted_at: '',
    updated_at: '',
  };
}

/**
 * Creates a provider sink with mock callbacks.
 * @returns The sink with successful default responses.
 */
export function sink(): ProviderSink {
  return {
    receive: vi.fn(async (event) => savedEvent(event)),
    current: vi.fn(async () => true),
    updateCursor: vi.fn(),
    answerInteraction: vi.fn(async () => {}),
    failed: vi.fn(),
  };
}

/**
 * Builds a JSON transport response.
 * @param body - Response data.
 * @param status - HTTP status code.
 * @returns The JSON response.
 */
export function json(body: JsonObject | Array<JsonObject>, status = 200): Response {
  return Response.json(body, { status });
}

/** Records outgoing frames and exposes explicit gateway event controls. */
export class FakeSocket extends EventTarget {
  sent: Array<{ op: number; d: JsonObject | number | null }> = [];
  closed = false;
  closeCode?: number;

  /**
   * Records an outgoing JSON frame.
   * @param data - Serialized gateway frame.
   * @returns Nothing.
   */
  send(data: string): void {
    this.sent.push(JSON.parse(data) as { op: number; d: JsonObject | number | null });
  }

  /**
   * Records a local socket close without dispatching an event.
   * @param code - Optional close status.
   * @returns Nothing.
   */
  close(code?: number): void {
    this.closed = true;
    this.closeCode = code;
  }

  /**
   * Dispatches an incoming gateway frame.
   * @param payload - Frame data to serialize.
   * @returns Nothing.
   */
  frame(payload: JsonObject): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }

  /**
   * Dispatches a remote socket close.
   * @param code - Close status sent to listeners.
   * @returns Nothing.
   */
  disconnect(code = 1006): void {
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }

  /**
   * Exposes this fake through the gateway socket interface.
   * @returns The socket port used by the provider.
   */
  port(): DiscordSocket {
    return this as DiscordSocket;
  }
}
