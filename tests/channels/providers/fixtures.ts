import { vi } from 'vitest';
import type {
  ChannelEvent,
  Connection,
  Delivery,
  DeliveryPart,
  JsonObject,
  NormalizedEvent,
  ProviderSink,
} from '../../../src/channel/types.js';
import type { DiscordSocket } from '../../../src/channel/discord/index.js';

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
export function sink(): ProviderSink {
  return {
    receive: vi.fn(async (event) => savedEvent(event)),
    current: vi.fn(async () => true),
    updateCursor: vi.fn(),
    answerInteraction: vi.fn(async () => {}),
    failed: vi.fn(),
  };
}
export function json(body: JsonObject | Array<JsonObject>, status = 200): Response {
  return Response.json(body, { status });
}
export class FakeSocket extends EventTarget {
  sent: Array<{ op: number; d: JsonObject | number | null }> = [];
  closed = false;
  closeCode?: number;
  send(data: string): void {
    this.sent.push(JSON.parse(data) as { op: number; d: JsonObject | number | null });
  }
  close(code?: number): void {
    this.closed = true;
    this.closeCode = code;
  }
  frame(payload: JsonObject): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }
  disconnect(code = 1006): void {
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }
  port(): DiscordSocket {
    return this as DiscordSocket;
  }
}
