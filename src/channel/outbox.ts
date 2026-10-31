import { ChannelError } from './types.js';
import type {
  Binding,
  Connection,
  Delivery,
  DeliveryPart,
  JsonObject,
  NewRecord,
  Provider,
} from './types.js';

export interface DeliverySource {
  key: string;
  purpose: string;
  expected_binding_epoch?: number;
  request_hash?: string;
}
export type Route = Pick<Binding, 'channel_key' | 'guild_key' | 'thread_key'>;
export function destinationSnapshot(provider: Provider, route: Route): JsonObject {
  return {
    channel_key: route.channel_key,
    guild_key: route.guild_key,
    thread_key: route.thread_key,
    physical_key: JSON.stringify(
      provider === 'discord'
        ? ['discord', route.thread_key || route.channel_key]
        : ['telegram', route.channel_key, route.thread_key],
    ),
  };
}
export function buildDelivery(
  source: DeliverySource,
  connection: Connection,
  route: Route & { id: number | null; epoch: number | null },
  [operation, payload]: [string, JsonObject],
): NewRecord<Delivery> {
  const destination = destinationSnapshot(connection.provider, route);
  if (source.request_hash) destination.request_hash = source.request_hash;
  let payloads: Array<JsonObject>;
  if (operation === 'send') {
    const text = payload.text as string;
    if (!text || Buffer.byteLength(JSON.stringify(payload)) > 65_536)
      throw new ChannelError('invalid_or_oversized_payload');
    const points = [...text];
    const size = connection.provider === 'discord' ? 1000 : 2000;
    payloads = [];
    for (let offset = 0; offset < points.length; offset += size)
      payloads.push({ text: points.slice(offset, offset + size).join('') });
  } else payloads = [payload];
  const parts: Array<DeliveryPart> = payloads.map((value, position) => ({
    position,
    text: (value.text as string) ?? '',
    payload: value,
    state: 'pending',
    message_key: null,
    attempts: 0,
    history: [],
    inserted_at: null,
    updated_at: null,
  }));
  return {
    connection_id: connection.id,
    binding_id: route.id,
    source_key: source.key,
    purpose: source.purpose,
    connection_epoch: connection.epoch,
    binding_epoch: route.epoch,
    destination,
    state: 'pending',
    operation,
    error: null,
    parts,
    current_part: 0,
  };
}
