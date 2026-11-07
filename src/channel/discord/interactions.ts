import type { Connection } from '../connectionTypes.ts';

import type { JsonObject } from '../jsonTypes.ts';

import type { NormalizedEvent } from '../eventTypes.ts';

import type { ProviderSink } from '../providerTypes.ts';

import { normalizeDiscord } from './events.ts';

import type { DiscordInteraction } from './events.ts';

import type { DiscordHttp } from './http.ts';

export type InteractionOutcome =
  | 'answered'
  | 'unsupported'
  | 'forbidden'
  | 'expired'
  | 'capacity'
  | 'duplicate'
  | 'rejected'
  | 'uncertain';

const discordEpoch = 1_420_070_400_000n;

function createdAt(id: string): number {
  if (!/^[0-9]{1,20}$/.test(id)) return 0;

  return Number((BigInt(id) >> 22n) + discordEpoch);
}

function fresh(id: string, started: number, now: number): boolean {
  const created = createdAt(id);

  return created > started && created <= now && now - created < 2500;
}

function supported(payload: DiscordInteraction, event: NormalizedEvent): boolean {
  return payload.type === 2 && ['/help', '/status'].includes(event.text);
}

function response(payload: DiscordInteraction, accepted: boolean): JsonObject {
  if (payload.type === 4) return { type: 8, data: { choices: [] } };

  return {
    type: 4,
    data: {
      content: accepted
        ? 'Request received; a response follows in this channel.'
        : 'Unsupported interaction. Available commands: /help, /status.',
      flags: 64,
      allowed_mentions: { parse: [] },
    },
  };
}

function authorized(
  connection: Connection,
  event: NormalizedEvent | null,
): event is NormalizedEvent {
  return (
    event !== null &&
    connection.enabled &&
    event.actor_key !== connection.bot_id &&
    connection.allowed_sender_ids.includes(event.actor_key)
  );
}

export class DiscordInteractions {
  private readonly started: number;
  private readonly attempts = new Map<string, { timestamp: number; outcome: InteractionOutcome }>();
  private active = 0;

  /**
   * Creates a bounded, short-lived interaction acknowledgment owner.
   * @param http - Bounded Discord callback client.
   * @param now - Millisecond clock used for interaction freshness and capacity expiry.
   */
  constructor(
    private readonly http: DiscordHttp,
    private readonly now: () => number = Date.now,
  ) {
    this.started = now();
  }

  private reserve(id: string): InteractionOutcome | null {
    const now = this.now();

    for (const [key, attempt] of this.attempts)
      if (now - attempt.timestamp >= 3000) this.attempts.delete(key);

    if (this.attempts.has(id)) return 'duplicate';
    if (!fresh(id, this.started, now)) return 'expired';
    if (this.attempts.size >= 2048 || this.active >= 16) return 'capacity';
    this.attempts.set(id, { timestamp: now, outcome: 'uncertain' });

    return null;
  }

  private async callback(
    payload: DiscordInteraction,
    accepted: boolean,
    signal: AbortSignal,
  ): Promise<InteractionOutcome> {
    if (!payload.token) return 'uncertain';
    this.active++;

    try {
      const receipt = await this.http.request(
        null,
        'POST',
        `/interactions/${payload.id}/${encodeURIComponent(payload.token)}/callback`,
        {
          body: response(payload, accepted),
          signal,
          timeout: Math.max(1, Math.min(2000, createdAt(payload.id) + 3000 - this.now())),
        },
      );

      if (receipt.status === 200 || receipt.status === 204)
        return accepted ? 'answered' : 'unsupported';

      return receipt.status >= 400 && receipt.status < 500 ? 'rejected' : 'uncertain';
    } catch {
      return 'uncertain';
    } finally {
      this.active--;
    }
  }

  private async current(sink: ProviderSink, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;

    return (await sink.current()) && !signal.aborted;
  }

  /**
   * Acknowledges one fresh authorized interaction before durable admission.
   * @param connection - Enabled connection snapshot and allowed sender identities.
   * @param payload - Raw interaction; its transient token is never persisted.
   * @param sink - Current-authority check and durable ingress callback.
   * @param signal - Cancellation signal for the acknowledgment attempt.
   * @returns Acknowledgment or filtering outcome.
   * @throws {Error} If authority lookup or durable ingress fails.
   */
  async handle(
    connection: Connection,
    payload: DiscordInteraction,
    sink: ProviderSink,
    signal: AbortSignal,
  ): Promise<InteractionOutcome> {
    const event = normalizeDiscord({ name: 'INTERACTION_CREATE', data: payload });

    if (!authorized(connection, event)) return 'forbidden';
    if (!(await this.current(sink, signal))) return 'forbidden';

    const reserved = this.reserve(payload.id);

    if (reserved) return reserved;

    const outcome = await this.callback(payload, supported(payload, event), signal);

    this.attempts.set(payload.id, { timestamp: this.now(), outcome });
    if (outcome !== 'answered' || !(await this.current(sink, signal))) return outcome;
    event.metadata = {
      interaction_id: payload.id,
      interaction_type: payload.type,
      gateway_ack_state: 'answered',
    };
    await sink.receive(event);

    return outcome;
  }
}
