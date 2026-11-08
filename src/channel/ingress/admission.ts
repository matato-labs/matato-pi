import { randomBytes } from 'node:crypto';

import { AdmissionCommands } from './admissionCommands.ts';

import { flushAdmission } from './admissionDrain.ts';

import { channelTurnInput } from '../turnContext.ts';

import { ChannelError } from '../types.ts';

import { AdmissionObservation } from './admissionObservation.ts';

import { orphanSession, sameConversation } from './admissionRouting.ts';

import { channelCommand, hasChannelAttachments, isControlCommand } from './admissionProtocol.ts';

import type {
  AdmissionDependencies,
  AdmissionJob as Job,
  ChannelCommand,
} from './admissionProtocol.ts';

export { channelCommands, channelCommand, isControlCommand } from './admissionProtocol.ts';
export type {
  AdmissionDependencies,
  AdmissionReactionPhase,
  ChannelCommand,
} from './admissionProtocol.ts';

import type { Binding, ChannelSessions, ChannelsRepository, ChannelTurn } from '../types.ts';

import type { ChannelEvent } from '../eventTypes.ts';

import type { Delivery } from '../delivery/records.ts';

const admissionStates = ['pending', 'preparing', 'admitting'];

const source = (event: ChannelEvent) => `channel:${event.id}`;

class AdmissionWorker {
  private readonly jobs = new Map<number, Job>();
  private readonly executing = new Map<Promise<void>, number>();
  private readonly observations = new Map<number, Job>();
  private readonly effects = new Map<number, { bindingId: number | null; done: Promise<void> }>();
  private readonly recovery = new Set<number>();
  private initialized = false;
  private stopped = false;
  private admissionCursor = 0;
  private observationCursor = 0;
  private readonly repo: ChannelsRepository;
  private readonly sessions: ChannelSessions;

  /**
   * Creates bounded admission and observation pools for durable channel events.
   * @param dependencies - Storage, sessions, route checks and output services.
   */
  constructor(private readonly dependencies: AdmissionDependencies) {
    this.repo = dependencies.repository;
    this.sessions = dependencies.sessions;
  }

  private initialize() {
    if (this.initialized) return;
    this.initialized = true;

    for (const event of this.repo.listEvents()) {
      if (event.state === 'admitting' || orphanSession(this.repo, event))
        this.recovery.add(event.id);
    }
  }

  private route(event: ChannelEvent): Binding | undefined {
    const connection = this.repo.getConnection(event.connection_id);

    if (
      !connection?.enabled ||
      connection.state !== 'connected' ||
      connection.epoch !== event.connection_epoch
    )
      return;

    return this.binding(event);
  }

  private binding(event: ChannelEvent): Binding | undefined {
    if (event.binding_id === null) return;

    const binding = this.repo.getBinding(event.binding_id);

    if (
      !binding ||
      binding.connection_id !== event.connection_id ||
      binding.state !== 'active' ||
      binding.epoch !== event.binding_epoch
    )
      return;

    return binding;
  }

  private required(job: Job, states: Array<string>): ChannelEvent {
    const event = this.repo.getEvent(job.eventId);

    if (!job.active || !event || !states.includes(event.state))
      throw new ChannelError('admission_interrupted');

    return event;
  }

  private live(job: Job, states: Array<string>): ChannelEvent {
    const event = this.required(job, states);

    if (!this.route(event)) {
      this.repo.updateEvent(event.id, { state: 'cancelled', error: 'stale or revoked route' });
      throw new ChannelError('admission_interrupted');
    }

    return event;
  }

  private async current(job: Job, states: Array<string>): Promise<ChannelEvent> {
    const before = this.live(job, states);
    const authorized = await this.dependencies.authorize(before);
    const event = this.live(job, states);

    if (!authorized) {
      this.repo.updateEvent(event.id, { state: 'cancelled', error: 'stale or revoked route' });
      throw new ChannelError('admission_interrupted');
    }

    return event;
  }

  private async cleanup(id: number) {
    const event = this.repo.getEvent(id);

    if (!event) return;

    const sessionId = event.admission_session_id;

    // Retired bindings retain history, too. Only unattached startup sessions are disposable.
    if (sessionId && orphanSession(this.repo, event)) {
      try {
        await this.sessions.delete(sessionId);
      } catch {
        /* Persisted session ID permits a later cleanup retry. */
      }
    }

    try {
      await this.dependencies.media?.cleanup?.(id);
    } catch {
      /* The media owner retains failed deletions. */
    }
  }

  private interrupt(job: Job) {
    if (!job.active) return;
    job.active = false;

    const event = this.repo.getEvent(job.eventId);

    if (event?.state === 'admitting')
      this.repo.updateEvent(event.id, {
        state: 'uncertain',
        error: 'Admission interrupted; not replayed.',
      });
  }

  private failed(job: Job, code: string) {
    if (job.active && this.repo.getEvent(job.eventId)?.state === 'admitting') {
      this.repo.updateEvent(job.eventId, { state: 'failed', error: code });
    }
    // Observation/authorization failures remain retryable; never turn them into a new dispatch.
  }

  private launch(
    event: ChannelEvent,
    pool: Map<number, Job>,
    operation: (job: Job) => Promise<void>,
  ) {
    let release = () => {};
    const interrupted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job: Job = {
      eventId: event.id,
      bindingId: event.binding_id,
      control: isControlCommand(event.payload.text),
      active: true,
      done: Promise.resolve(),
      interrupt: () => {
        this.interrupt(job);
        release();
      },
    };

    pool.set(event.id, job);

    const timer = setTimeout(job.interrupt, 40_000);
    const running = operation(job)
      .catch((error) => {
        this.failed(job, error instanceof ChannelError ? error.code : 'admission_failed');
      })
      .finally(() => this.cleanup(event.id))
      .finally(() => this.executing.delete(running));

    this.executing.set(running, event.id);
    job.done = Promise.race([running, interrupted]).finally(() => {
      clearTimeout(timer);
      job.active = false;
      pool.delete(event.id);
      this.recovery.delete(event.id);
    });
  }

  private async effect<T>(job: Job, operation: () => Promise<T>): Promise<T> {
    this.live(job, ['admitting']);

    const result = operation();
    const entry = {
      bindingId: job.bindingId,
      done: result.then(
        () => {},
        () => {},
      ),
    };

    this.effects.set(job.eventId, entry);

    try {
      return await result;
    } finally {
      if (this.effects.get(job.eventId) === entry) this.effects.delete(job.eventId);
    }
  }

  private commandDelivery(event: ChannelEvent): Delivery | undefined {
    return this.repo
      .listDeliveries()
      .find(
        (delivery) =>
          delivery.connection_id === event.connection_id &&
          delivery.source_key === `command:${event.id}`,
      );
  }

  private link(job: Job, turn: ChannelTurn) {
    const event = this.live(job, ['admitting', 'uncertain']);
    const binding = this.binding(event);

    if (binding && !binding.session_id && event.admission_session_id) {
      this.repo.updateBinding(binding.id, { session_id: event.admission_session_id });
    }
    this.repo.updateEvent(event.id, {
      state: 'running',
      turn_id: turn.id,
      prepared_input: null,
      error: null,
    });
  }

  private async reconcile(job: Job) {
    let event = this.required(job, ['admitting', 'uncertain']);

    if (channelCommand(event.payload.text) && this.commandDelivery(event)) {
      this.repo.updateEvent(event.id, { state: 'completed', error: null });

      return;
    }
    event = await this.current(job, ['admitting', 'uncertain']);

    const turn = await this.sessions.turnBySource(source(event));

    await this.current(job, ['admitting', 'uncertain']);
    event = this.live(job, ['admitting', 'uncertain']);
    if (turn) this.link(job, turn);
    else if (event.state === 'admitting')
      this.repo.updateEvent(event.id, {
        state: 'uncertain',
        error: 'Admission interrupted; not replayed.',
      });
  }

  private conversationReady(event: ChannelEvent): boolean {
    const delivery = this.repo
      .listDeliveries()
      .filter((item) => item.binding_id === event.binding_id && item.purpose === 'conversation')
      .sort((a, b) => b.id - a.id)[0];

    if (!delivery) return !event.payload.conversation_start;
    if (delivery.state === 'cancelled') {
      this.repo.updateEvent(event.id, { state: 'cancelled', error: 'Thread creation cancelled' });

      return false;
    }
    if (delivery.state === 'rejected' || delivery.state === 'failed') {
      this.repo.updateEvent(event.id, { state: 'failed', error: 'Thread creation failed' });

      return false;
    }

    return (
      delivery.state === 'sent' ||
      (delivery.parts.length > 0 && delivery.parts.every((part) => part.state === 'sent'))
    );
  }

  private earlierAdmission(event: ChannelEvent): boolean {
    return this.repo
      .listEvents()
      .some(
        (other) =>
          sameConversation(this.repo, event, other.binding_id) &&
          other.id < event.id &&
          (admissionStates.includes(other.state) ||
            (other.state === 'uncertain' && other.turn_id === null)),
      );
  }

  private async cancelEarlier(event: ChannelEvent) {
    for (const earlier of this.repo.listEvents(admissionStates)) {
      if (!sameConversation(this.repo, event, earlier.binding_id) || earlier.id >= event.id)
        continue;
      this.repo.updateEvent(earlier.id, {
        state: 'cancelled',
        error: 'Cancelled by conversation control.',
      });
      this.jobs.get(earlier.id)?.interrupt();
    }

    // Promises cannot kill runtime calls. A stop must await bound open/submit before acknowledging;
    // its own deadline fails closed if the effect never settles.
    await Promise.all(
      [...this.effects]
        .filter(
          ([id, entry]) => id < event.id && sameConversation(this.repo, event, entry.bindingId),
        )
        .map(([, entry]) => entry.done),
    );
  }

  private async command(job: Job, name: ChannelCommand) {
    await new AdmissionCommands(this.dependencies).run(
      {
        current: () => this.current(job, ['admitting']),
        live: () => this.live(job, ['admitting']),
        required: () => this.required(job, ['admitting']),
        route: (event) => this.route(event),
        cancelEarlier: (event) => this.cancelEarlier(event),
        complete: () => {
          if (job.active && this.repo.getEvent(job.eventId)?.state === 'admitting')
            this.repo.updateEvent(job.eventId, { state: 'completed', error: null });
        },
      },
      name,
    );
  }

  private async mediaFailure(job: Job) {
    await this.current(job, ['media_failed']);

    const event = this.live(job, ['media_failed']);

    await this.dependencies.enqueue(
      {
        key: `media-error:${event.id}`,
        purpose: 'information',
        expected_binding_epoch: event.binding_epoch!,
      },
      event.binding_id!,
      'I could not process the attachment. Ask the operator to check media limits and storage.',
    );
    await this.current(job, ['media_failed']);
    this.live(job, ['media_failed']);
    this.repo.updateEvent(event.id, { state: 'failed' });
  }

  private async prepare(job: Job, event: ChannelEvent): Promise<boolean> {
    event = this.live(job, ['pending']);
    if (event.prepared_input || !hasChannelAttachments(event)) return true;
    if (!this.dependencies.media) {
      this.repo.updateEvent(event.id, {
        state: 'media_failed',
        error: 'Attachment processing unavailable; no agent turn was started.',
      });

      return false;
    }
    await this.dependencies.media.prepare(event.id);
    if (!job.active) return false;

    const prepared = this.repo.getEvent(event.id);

    if (prepared?.state === 'media_failed') {
      await this.mediaFailure(job);

      return false;
    }

    return prepared?.state === 'pending' && prepared.prepared_input !== null;
  }

  private supported(event: ChannelEvent, name: ChannelCommand | null): boolean {
    if (event.payload.kind === 'message') return true;
    if (event.payload.kind === 'interaction' && (name === '/help' || name === '/status'))
      return true;
    this.repo.updateEvent(event.id, { state: 'rejected', error: 'unsupported event kind' });

    return false;
  }

  private async admit(job: Job) {
    await this.current(job, ['pending', 'media_failed']);

    let event = this.live(job, ['pending', 'media_failed']);

    if (!this.conversationReady(event)) return;
    if (event.state === 'media_failed') {
      await this.mediaFailure(job);

      return;
    }

    const name = channelCommand(event.payload.text);

    if (!this.supported(event, name)) return;
    if (name) {
      this.repo.updateEvent(event.id, { state: 'admitting' });
      await this.command(job, name);

      return;
    }
    if (!(await this.prepare(job, event))) return;
    await this.current(job, ['pending']);
    event = this.live(job, ['pending']);
    if (!event.prepared_input && !event.payload.text.trim()) {
      this.repo.updateEvent(event.id, { state: 'rejected', error: 'unsupported non-text message' });

      return;
    }
    await this.startSession(job, event);
  }

  private async startSession(job: Job, event: ChannelEvent) {
    event = this.live(job, ['pending']);

    let binding = this.route(event)!;
    let sessionId = binding.session_id ?? randomBytes(9).toString('base64url');

    this.repo.updateEvent(event.id, { state: 'admitting', admission_session_id: sessionId });
    if (!binding.session_id) {
      const connection = this.repo.getConnection(event.connection_id)!;
      const id = await this.sessions.create({
        id: sessionId,
        name: `${connection.label}: ${binding.scope_key}`,
        agent_id: connection.agent_id,
        source: 'channel',
      });

      // Even a late alternate ID must be durable before readiness or orphan cleanup.
      if (this.repo.getEvent(event.id))
        this.repo.updateEvent(event.id, { admission_session_id: id });
      sessionId = id;
    }
    await this.current(job, ['admitting']);
    this.live(job, ['admitting']);
    if (binding.session_id) await this.effect(job, () => this.sessions.open(sessionId));
    else await this.sessions.open(sessionId);
    await this.current(job, ['admitting']);
    event = this.live(job, ['admitting']);
    binding = this.route(event)!;
    if (binding.session_id && binding.session_id !== sessionId)
      throw new ChannelError('session_binding_changed');
    this.repo.updateBinding(binding.id, { session_id: sessionId });
    await this.submit(job, event, sessionId);
  }

  private async submit(job: Job, event: ChannelEvent, sessionId: string) {
    try {
      const turn = await this.effect(job, () =>
        this.sessions.submitTurn(
          sessionId,
          channelTurnInput(this.repo.getConnection(event.connection_id)!, event),
          {
            key: source(event),
            kind: 'channel',
          },
        ),
      );

      await this.current(job, ['admitting']);
      this.link(job, turn);
    } catch {
      if (!job.active || this.repo.getEvent(event.id)?.state !== 'admitting') return;
      this.repo.updateEvent(event.id, {
        state: 'uncertain',
        error: 'Admission interrupted; not replayed.',
      });
      await this.reconcile(job);
    }
  }

  private async observe(job: Job) {
    await new AdmissionObservation(this.dependencies).observe({
      current: () => this.current(job, ['running', 'uncertain']),
      live: () => this.live(job, ['running', 'uncertain']),
      reconcile: () => this.reconcile(job),
      active: () => job.active,
    });
  }

  private scheduleRecovery() {
    for (const id of this.recovery) {
      if (this.jobs.size >= 4) break;
      if (this.jobs.has(id)) continue;

      const event = this.repo.getEvent(id);

      if (!event) {
        this.recovery.delete(id);
        continue;
      }
      this.launch(event, this.jobs, async (job) => {
        if (event.state === 'admitting') await this.reconcile(job);
      });
    }
  }

  private available(event: ChannelEvent): boolean {
    if (this.jobs.has(event.id) || this.observations.has(event.id)) return false;

    const control = isControlCommand(event.payload.text);

    if (
      [...this.jobs.values()].some(
        (job) => sameConversation(this.repo, event, job.bindingId) && (!control || job.control),
      )
    )
      return false;

    return control || !this.earlierAdmission(event);
  }

  private ordered(states: Array<string>, cursor: number): Array<ChannelEvent> {
    const events = this.repo.listEvents(states).sort((a, b) => a.id - b.id);

    return [
      ...events.filter((event) => event.id > cursor),
      ...events.filter((event) => event.id <= cursor),
    ];
  }

  private schedulePending() {
    const events = this.ordered(['pending', 'media_failed'], this.admissionCursor);

    // Reserve controls first, so a batch of unopened messages cannot hide an already queued stop.
    events.sort(
      (a, b) =>
        Number(isControlCommand(b.payload.text)) - Number(isControlCommand(a.payload.text)) ||
        (isControlCommand(a.payload.text) ? a.id - b.id : 0),
    );

    for (const event of events) {
      if (this.jobs.size >= 4) break;
      if (!this.available(event)) continue;
      this.admissionCursor = event.id;
      this.launch(event, this.jobs, (job) => this.admit(job));
    }
  }

  /**
   * Schedules bounded recovery, admission and turn-observation jobs.
   * @returns Resolves after jobs are scheduled, not after they finish.
   */
  async tick(): Promise<void> {
    if (this.stopped) return;
    this.initialize();
    this.scheduleRecovery();
    this.schedulePending();

    for (const event of this.ordered(['running', 'uncertain'], this.observationCursor)) {
      if (this.observations.size >= 4) break;
      if (this.jobs.has(event.id) || this.observations.has(event.id)) continue;
      this.observationCursor = event.id;
      this.launch(event, this.observations, (job) => this.observe(job));
    }
  }

  /**
   * Reopens stopped admission and reconciles interrupted source-key submissions.
   * @returns Resolves after recovery jobs settle.
   */
  async recover(): Promise<void> {
    if (this.stopped) {
      await Promise.all(
        [...this.jobs.values(), ...this.observations.values()].map((job) => job.done),
      );
      this.stopped = false;
      this.initialized = false;
      this.recovery.clear();
    }
    this.initialize();

    while (this.recovery.size > 0 && !this.stopped) {
      this.scheduleRecovery();
      await Promise.all([...this.jobs.values()].map((job) => job.done));
    }
  }

  /**
   * Drains selected admission operations, including interrupted runtime calls.
   * @param ids - Already-cancelled event IDs.
   * @returns Resolves after selected operations and cleanup finish.
   */
  async cancel(ids: Array<number>): Promise<void> {
    for (const id of ids) {
      this.jobs.get(id)?.interrupt();
      this.observations.get(id)?.interrupt();
    }

    await Promise.all(
      [...this.executing].filter(([, id]) => ids.includes(id)).map(([work]) => work),
    );
  }

  /**
   * Scans admission until durable progress stops.
   * @returns Resolves when current work is idle or stopped.
   */
  flush(): Promise<void> {
    return flushAdmission({
      repository: this.repo,
      tick: () => this.tick(),
      stopped: () => this.stopped,
      jobs: () => [...this.jobs.values(), ...this.observations.values()].map((job) => job.done),
    });
  }

  /**
   * Interrupts owned jobs without replaying ambiguous session submissions.
   * @returns Resolves after current job waits are released.
   */
  async stop(): Promise<void> {
    this.stopped = true;

    const active = [...this.jobs.values(), ...this.observations.values()];

    for (const job of active) job.interrupt();

    await Promise.all(active.map((job) => job.done));
  }
}

/**
 * Creates one bounded admission owner for persisted channel events.
 * @param dependencies - Repository, sessions, route authorization and output services.
 * @returns Explicit scan, recovery, drain and shutdown API.
 */
export function createAdmissionWorker(dependencies: AdmissionDependencies) {
  const worker = new AdmissionWorker(dependencies);

  return {
    /**
     * Schedules bounded admission and observation jobs.
     * @returns Resolves after scheduling.
     */
    tick: () => worker.tick(),

    /**
     * Reconciles interrupted admission without replaying submissions.
     * @returns Resolves after recovery jobs settle.
     */
    recover: () => worker.recover(),

    /**
     * Interrupts owned jobs and fences new work.
     * @returns Resolves after job waits are released.
     */
    stop: () => worker.stop(),

    /**
     * Waits for scans to stop making durable progress.
     * @returns Resolves when current work is idle.
     */
    flush: () => worker.flush(),

    /**
     * Drains selected admission operations before deletion.
     * @param ids - Already-cancelled event IDs.
     * @returns Resolves after related operations finish.
     */
    cancel: (ids: Array<number>) => worker.cancel(ids),
  };
}
