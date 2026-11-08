import type { Binding, ChannelSessions, ChannelsRepository } from '../types.ts';

import type { ChannelEvent } from '../eventTypes.ts';

import type { Delivery } from '../delivery/records.ts';

import type { JsonObject } from '../jsonTypes.ts';

export const channelCommands = ['/help', '/status', '/stop', '/new', '/reset'] as const;

export const channelHelp =
  'Send text or an attachment. Images go to Pi; other supported files are provided as local paths. ' +
  '/status shows this route; /stop stops this bot’s work. /new and /reset preserve its shared history. ' +
  'Native actions need explicit operator configuration.';

export type ChannelCommand = (typeof channelCommands)[number];

export type AdmissionReactionPhase = 'start' | 'success' | 'failure';

export interface AdmissionJob {
  eventId: number;
  bindingId: number | null;
  control: boolean;
  active: boolean;
  done: Promise<void>;

  /** Releases the job wait and fences any late admission effects. */
  interrupt(): void;
}

export interface AdmissionDependencies {
  repository: ChannelsRepository;
  sessions: ChannelSessions;

  /**
   * Rechecks credentials and route generations already admitted by ingress.
   * @param event - Persisted event with pinned authority.
   * @returns Whether current authority permits admission.
   */
  authorize(event: ChannelEvent): Promise<boolean>;

  /**
   * Persists an idempotent command response or completed turn reply.
   * @param source - Stable source key, purpose and expected binding generation.
   * @param bindingId - Destination binding ID.
   * @param text - Plain response text.
   * @returns Existing or newly queued delivery.
   * @throws {ChannelError} If the binding is stale or the payload is invalid.
   */
  enqueue(
    source: { key: string; purpose: string; expected_binding_epoch?: number },
    bindingId: number,
    text: string,
  ): Promise<Delivery>;

  /**
   * Replaces an active binding without deleting its history.
   * @param id - Binding to retire.
   * @param epoch - Required current generation.
   * @returns New active binding.
   * @throws {ChannelError} If missing or stale.
   */
  resetBinding(id: number, epoch: number): Binding;

  /**
   * Persists lifecycle reactions idempotently by event ID and phase.
   * @param event - Source message.
   * @param phase - Turn lifecycle phase.
   * @returns Resolves after reaction reservation.
   */
  reaction(event: ChannelEvent, phase: AdmissionReactionPhase): Promise<void>;

  media?: {
    /**
     * Reserves attachment preparation without reviving cancelled events.
     * @param id - Event ID.
     * @returns Resolves after reservation or preparation completion.
     */
    prepare(id: number): Promise<void>;

    /**
     * Reclaims incomplete attachment candidates for an event.
     * @param id - Event ID.
     * @returns Optional promise for cleanup completion.
     */
    cleanup?(id: number): void | Promise<void>;
  };

  /**
   * Supplies the optional admission clock.
   * @returns Current time.
   */
  now?: () => Date;
}

/**
 * Checks direct or metadata attachment lists without downloading media.
 * @param event - Normalized persisted event.
 * @returns Whether at least one attachment is present.
 */
export function hasChannelAttachments(event: ChannelEvent): boolean {
  const metadata = event.payload.metadata as { attachments?: Array<JsonObject> } | undefined;

  return (event.payload.attachments ?? metadata?.attachments ?? []).length > 0;
}

/**
 * Recognizes an exact supported command in the first text token.
 * @param text - Incoming message text.
 * @returns Supported command, or null for ordinary text.
 */
export function channelCommand(text: string): ChannelCommand | null {
  const first = text.trim().split(/\s+/, 1)[0];

  return channelCommands.find((command) => command === first) ?? null;
}

/**
 * Checks whether a command may interrupt earlier conversation admission.
 * @param text - Incoming message text.
 * @returns Whether the first token is /stop, /new or /reset.
 */
export function isControlCommand(text: string): boolean {
  const command = channelCommand(text);

  return command === '/stop' || command === '/new' || command === '/reset';
}
