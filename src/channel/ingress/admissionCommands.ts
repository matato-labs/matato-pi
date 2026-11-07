import { ChannelError } from '../types.ts';

import type { Binding } from '../types.ts';

import type { ChannelEvent } from '../eventTypes.ts';

import { channelHelp } from './admissionProtocol.ts';

import type { AdmissionDependencies, ChannelCommand } from './admissionProtocol.ts';

export interface AdmissionCommandContext {
  /**
   * Revalidates the active admission after asynchronous work.
   * @returns Current authorized event.
   * @throws {ChannelError} If admission was interrupted or authority changed.
   */
  current(): Promise<ChannelEvent>;

  /**
   * Reads the active admission synchronously.
   * @returns Current event.
   * @throws {ChannelError} If admission was interrupted or the route is stale.
   */
  live(): ChannelEvent;

  /**
   * Reads the active admission without checking its possibly replaced binding.
   * @returns Current admitting event.
   * @throws {ChannelError} If the admission job is no longer active.
   */
  required(): ChannelEvent;

  /**
   * Validates an event's pinned connection and binding generations.
   * @param event - Event snapshot, optionally with a replacement binding.
   * @returns Active binding, or undefined for stale or revoked authority.
   */
  route(event: ChannelEvent): Binding | undefined;

  /**
   * Cancels earlier admissions and waits for their bound runtime effects.
   * @param event - Command event defining the conversation and ordering boundary.
   * @returns Resolves when earlier effects settle.
   */
  cancelEarlier(event: ChannelEvent): Promise<void>;

  /**
   * Completes an admission only if its job remains active.
   */
  complete(): void;
}

export class AdmissionCommands {
  /**
   * Creates command handling with the same durable services as admission.
   * @param dependencies - Repository, sessions, response enqueue and binding reset services.
   */
  constructor(private readonly dependencies: AdmissionDependencies) {}

  private async reply(context: AdmissionCommandContext, binding: Binding, text: string) {
    const event = context.required();
    if (!context.route({ ...event, binding_id: binding.id, binding_epoch: binding.epoch }))
      throw new ChannelError('stale_binding_epoch');

    await this.dependencies.enqueue(
      {
        key: `command:${event.id}`,
        purpose: 'information',
        expected_binding_epoch: binding.epoch,
      },
      binding.id,
      text,
    );
    context.complete();
  }

  private async stopRuntime(context: AdmissionCommandContext, binding: Binding) {
    context.live();
    const repository = this.dependencies.repository;
    const sessionId =
      binding.session_id ??
      (repository.getConnection(binding.connection_id)?.agent_id != null
        ? repository.listBindings(binding.connection_id).find((item) => item.session_id)?.session_id
        : null);

    if (!sessionId) return;

    await this.dependencies.sessions.stop(sessionId);
    await context.current();

    const peer = await this.dependencies.sessions.peerContext(sessionId);

    await context.current();
    if (peer !== null) throw new ChannelError('runtime_stop_not_confirmed');
  }

  /**
   * Handles one validated conversation command without replaying existing responses.
   * @param context - Active admission checks and completion callbacks.
   * @param name - Recognized command name.
   * @returns Resolves after the response reservation or command completion.
   * @throws {ChannelError} If authority changes, runtime shutdown is unconfirmed or enqueue fails.
   */
  async run(context: AdmissionCommandContext, name: ChannelCommand) {
    await context.current();

    let event = context.live();
    let binding = context.route(event)!;
    const existing = this.dependencies.repository
      .listDeliveries()
      .some(
        (delivery) =>
          delivery.connection_id === event.connection_id &&
          delivery.source_key === `command:${event.id}`,
      );

    if (existing) {
      context.complete();

      return;
    }

    if (event.payload.text.trim().split(/\s+/).length !== 1) {
      await this.reply(context, binding, 'This command does not accept arguments.');

      return;
    }

    if (name === '/help') {
      await this.reply(context, binding, channelHelp);

      return;
    }

    if (name === '/status') {
      await this.reply(
        context,
        binding,
        `Route ${binding.id}: ${binding.state}; generation ${binding.epoch}.`,
      );

      return;
    }

    if (
      name !== '/stop' &&
      this.dependencies.repository.getConnection(event.connection_id)?.agent_id !== null
    ) {
      await this.reply(
        context,
        binding,
        'This bot uses one shared conversation. History is preserved. Use /stop to stop its work.',
      );

      return;
    }

    await context.cancelEarlier(event);
    event = await context.current();
    binding = context.route(event)!;
    await this.stopRuntime(context, binding);

    if (name === '/stop') {
      await this.reply(
        context,
        binding,
        "Stopped this conversation's runtime and queued turns. History is preserved.",
      );

      return;
    }

    context.live();

    const replacement = this.dependencies.resetBinding(binding.id, binding.epoch);

    await this.reply(
      context,
      replacement,
      'Started a fresh conversation binding. Previous history is preserved.',
    );
  }
}
