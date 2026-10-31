import type {
  BotMessage,
  BotMessagesDependencies,
  BotPeerContext,
  BotTurn,
  DeliveryStatus,
  MessageChanges,
  MessageStatus,
} from './types.js';

import { busy, live, reject } from './validation.js';

function truncateResult(result: string): string {
  const segments: Array<string> = [];

  for (const { segment } of new Intl.Segmenter(undefined, {
    granularity: 'grapheme',
  }).segment(result)) {
    if (segments.length === 24000) break;

    segments.push(segment);
  }

  return segments.join('');
}

function laterTurn(turn: BotTurn, previous: BotTurn | null): boolean {
  if (!previous) return true;

  return turn.insertedAt === previous.insertedAt
    ? turn.id > previous.id
    : turn.insertedAt > previous.insertedAt;
}

export class BotLedger {
  readonly repo;

  readonly sessions;

  readonly agents;

  /**
   * Read the injected messaging clock.
   * @returns The current date.
   */
  readonly now;

  /**
   * Allocate a new durable message identifier.
   * @returns The new message ID.
   */
  readonly newId;

  /**
   * Notify durable child admission inside the caller transaction.
   * @param message - The newly queued child.
   * @param sourceTurn - The durable source turn.
   * @throws An admission-hook error to roll back the caller transaction.
   */
  readonly onMessageQueued;

  /**
   * Bind durable messaging storage, session access, and clock dependencies.
   * @param dependencies - The messaging adapters and optional admission callback.
   */
  constructor(dependencies: BotMessagesDependencies) {
    this.repo = dependencies.repository;
    this.sessions = dependencies.sessions;
    this.agents = dependencies.agents;
    this.onMessageQueued = dependencies.onMessageQueued;
    this.now = dependencies.now ?? (() => new Date());
    this.newId = dependencies.newId ?? (() => crypto.randomUUID());
  }

  /**
   * Find the latest execution or consumed-child continuation for a message.
   * @param message - The owning message.
   * @returns The latest matching turn, or null.
   * @throws BotMessagingError if a source key belongs to another session or input.
   */
  async executionTurn(message: BotMessage): Promise<BotTurn | null> {
    const children = this.repo.list({
      parentId: message.id,
      deliveryStatuses: ['consumed', 'uncertain'],
    });
    const keys = [
      `bot-message:${message.id}`,
      ...children.map((child) => `bot-result:${child.id}`),
    ];
    let latest: BotTurn | null = null;

    for (const key of keys) {
      const turn = await this.sessions.turnBySource(key);

      if (!turn) continue;

      if (turn.sessionId !== message.sessionId || turn.sourceKey !== key)
        reject('Turn source key already used for different input');

      if (laterTurn(turn, latest)) latest = turn;
    }

    return latest;
  }

  /**
   * Read the injected clock as an ISO timestamp.
   * @returns The current ISO timestamp.
   */
  timestamp(): string {
    return this.now().toISOString();
  }

  /**
   * Update a message and refresh its modification timestamp.
   * @param message - The message to update.
   * @param changes - The fields to change.
   * @returns The updated message.
   */
  update(message: BotMessage, changes: MessageChanges): BotMessage {
    return this.repo.update(message.id, {
      ...changes,
      updatedAt: this.timestamp(),
    });
  }

  /**
   * Store a terminal result capped at 24,000 graphemes.
   * @param message - The message to settle.
   * @param status - The terminal outcome.
   * @param result - The result text to store.
   * @returns The settled message.
   */
  settle(message: BotMessage, status: 'completed' | 'failed', result: string): BotMessage {
    return this.update(message, { status, result: truncateResult(result) });
  }

  /**
   * Update the result-delivery state and modification timestamp.
   * @param message - The message whose result is being delivered.
   * @param deliveryStatus - The new delivery state.
   * @returns The updated message.
   */
  delivery(message: BotMessage, deliveryStatus: DeliveryStatus): BotMessage {
    return this.update(message, { deliveryStatus });
  }

  /**
   * Check whether a bot exists and is not archived.
   * @param id - The bot ID, or null when no owner is known.
   * @returns Whether the bot can participate in messaging.
   */
  async available(id: number | null): Promise<boolean> {
    if (id === null) return false;

    const bot = await this.agents.get(id);

    return bot !== null && bot.archivedAt === null;
  }

  /**
   * Resolve the source agent only when session and parent ownership agree.
   * @param message - The message whose source is checked.
   * @returns The verified source agent ID, or null.
   */
  async sourceAgent(message: BotMessage): Promise<number | null> {
    const source = await this.sessions.get(message.sourceSessionId);
    const owner = message.parentId ? this.repo.get(message.parentId) : message;

    return source?.agentId === owner?.recipientId ? (source?.agentId ?? null) : null;
  }

  /**
   * Validate an active source bot and recheck its generation and ownership.
   * @param source - The source session ID.
   * @returns The current verified peer context.
   * @throws BotMessagingError for an unavailable bot or changed session ownership.
   */
  async context(source: string): Promise<BotPeerContext> {
    const peer = await this.sessions.peerContext(source);

    if (!peer || peer.agentId === null) reject('Bot messaging requires an active bot session');

    if (!(await this.available(peer.agentId))) reject('Source bot missing or archived');

    const session = await this.sessions.get(source);

    if (!session || session.agentId !== peer.agentId) reject('Source session ownership changed');

    const latest = await this.sessions.peerContext(source);

    return this.sameGeneration(peer, latest);
  }

  /**
   * Fence admission against changed session generations or owners.
   * @param peer - The context captured before asynchronous work.
   * @param latest - The context read after that work.
   * @returns A copy of the matching latest context.
   * @throws BotMessagingError if the session disappeared or its identity changed.
   */
  sameGeneration(peer: BotPeerContext, latest: BotPeerContext | null): BotPeerContext {
    if (!latest || latest.generation !== peer.generation || latest.agentId !== peer.agentId) {
      reject('Source session generation changed before admission');
    }

    return { ...latest };
  }

  /**
   * Check all recipient sessions for a busy runtime.
   * @param id - The recipient agent ID.
   * @returns Whether any recipient runtime is busy.
   */
  async busyRecipient(id: number): Promise<boolean> {
    for (const session of await this.sessions.list()) {
      if (session.agentId !== id) continue;

      const peer = await this.sessions.peerContext(session.id);

      if (peer && busy.has(peer.status)) return true;
    }

    return false;
  }

  /**
   * Walk a message and its parents up to the root.
   * @param message - The message at the end of the ancestry chain.
   * @returns The message followed by its ancestors.
   * @throws BotMessagingError for a parent cycle or missing parent.
   */
  lineage(message: BotMessage): Array<BotMessage> {
    const ancestors: Array<BotMessage> = [];
    const seen = new Set<string>();
    let current: BotMessage | null = message;

    while (current) {
      if (seen.has(current.id)) reject('Invalid message parent cycle');

      seen.add(current.id);
      ancestors.push(current);
      if (current.parentId === null) break;

      current = this.repo.get(current.parentId);
      if (!current) reject('Message parent missing');
    }

    return ancestors;
  }

  /**
   * Collect the complete message tree from its root.
   * @param message - Any message in the tree.
   * @returns The root followed by its descendants.
   * @throws BotMessagingError if the ancestry is invalid.
   */
  tree(message: BotMessage): Array<BotMessage> {
    const root = this.lineage(message).at(-1)!;
    const rows = [root];
    const seen = new Set([root.id]);

    for (const row of rows) {
      const children = this.repo.list({ parentId: row.id }).filter((child) => !seen.has(child.id));

      children.forEach((child) => seen.add(child.id));
      rows.push(...children);
    }

    return rows;
  }

  /**
   * Persist a message with defaults and notify the durable admission hook when needed.
   * @param values - The required source, recipient, generation, and content plus optional fields.
   * @param sourceTurn - The durable source turn for reply-enabled child admission, if available.
   * @returns The inserted message.
   * @throws Admission-hook errors propagate so the caller can roll back its transaction.
   */
  insert(
    values: Pick<BotMessage, 'sourceSessionId' | 'recipientId' | 'generation' | 'message'> &
      Partial<BotMessage>,
    sourceTurn: BotTurn | null = null,
  ): BotMessage {
    const message = this.repo.insert({
      id: this.newId(),
      parentId: null,
      sessionId: null,
      threadMode: 'standing',
      status: 'queued',
      result: null,
      started: false,
      deliveryStatus: 'pending',
      insertedAt: this.timestamp(),
      updatedAt: this.timestamp(),
      ...values,
    });

    if (sourceTurn && message.deliveryStatus === 'pending')
      this.onMessageQueued?.(message, sourceTurn);

    return message;
  }

  /**
   * Check whether a child still executes or owes a result report.
   * @param id - The parent message ID.
   * @returns Whether child work or delivery remains outstanding.
   */
  childrenOwed(id: string): boolean {
    return this.repo
      .list({ parentId: id })
      .some((child) => this.liveChild(child) || this.owedReport(child));
  }

  /**
   * Check whether a child has live work with replies enabled.
   * @param child - The child message.
   * @returns Whether the child is queued, running, or waiting and not disabled.
   */
  liveChild(child: BotMessage): boolean {
    return live.includes(child.status) && child.deliveryStatus !== 'disabled';
  }

  /**
   * Check whether a terminal child still owes delivery.
   * @param child - The child message.
   * @returns Whether a completed or failed child is pending or sending.
   */
  owedReport(child: BotMessage): boolean {
    return (
      ['completed', 'failed'].includes(child.status) &&
      ['pending', 'sending'].includes(child.deliveryStatus)
    );
  }

  /**
   * List child messages matching execution and delivery states.
   * @param statuses - The allowed execution states.
   * @param deliveryStatuses - The allowed result-delivery states.
   * @returns The matching nonroot messages.
   */
  rows(statuses: Array<MessageStatus>, deliveryStatuses: Array<DeliveryStatus>): Array<BotMessage> {
    return this.repo.list({ statuses, deliveryStatuses, childrenOnly: true });
  }
}
