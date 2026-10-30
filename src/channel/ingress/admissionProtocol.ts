import type { Binding, ChannelEvent, ChannelSessions, ChannelsRepository, Delivery } from '../types.js';

export const channelCommands = ['/help', '/status', '/stop', '/new', '/reset'] as const;
export const channelHelp =
  'Send text or an attachment. Images go to Pi; other supported files are provided as local paths. ' +
  '/status shows this route; /stop stops its work; /new or /reset opens fresh history. ' +
  'Native actions need explicit operator configuration.';
export type ChannelCommand = (typeof channelCommands)[number];
export type AdmissionReactionPhase = 'start' | 'success' | 'failure';
export interface AdmissionDependencies {
  repository: ChannelsRepository;
  sessions: ChannelSessions;
  // Check current credentials/epochs, not the allowlists already decided at ingress.
  authorize(event: ChannelEvent): Promise<boolean>;
  enqueue(
    source: { key: string; purpose: string; expected_binding_epoch?: number },
    bindingId: number,
    text: string,
  ): Promise<Delivery>;
  resetBinding(id: number, epoch: number): Binding;
  // Persist idempotently by event ID + phase, including across worker restarts.
  reaction(event: ChannelEvent, phase: AdmissionReactionPhase): Promise<void>;
  // Own preparation state/artifacts; resolve after reservation or completion. Never revive cancelled events.
  media?: { prepare(id: number): Promise<void>; cleanup?(id: number): void | Promise<void> };
  now?: () => Date;
}

export function channelCommand(text: string): ChannelCommand | null {
  const first = text.trim().split(/\s+/, 1)[0];
  return channelCommands.find((command) => command === first) ?? null;
}
export function isControlCommand(text: string): boolean {
  const command = channelCommand(text);
  return command === '/stop' || command === '/new' || command === '/reset';
}
