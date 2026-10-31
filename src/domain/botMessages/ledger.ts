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
  readonly now;
  readonly newId;
  readonly onMessageQueued;

  constructor(dependencies: BotMessagesDependencies) {
    this.repo = dependencies.repository;
    this.sessions = dependencies.sessions;
    this.agents = dependencies.agents;
    this.onMessageQueued = dependencies.onMessageQueued;
    this.now = dependencies.now ?? (() => new Date());
    this.newId = dependencies.newId ?? (() => crypto.randomUUID());
  }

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

  timestamp(): string {
    return this.now().toISOString();
  }

  update(message: BotMessage, changes: MessageChanges): BotMessage {
    return this.repo.update(message.id, {
      ...changes,
      updatedAt: this.timestamp(),
    });
  }

  settle(message: BotMessage, status: 'completed' | 'failed', result: string): BotMessage {
    return this.update(message, { status, result: truncateResult(result) });
  }

  delivery(message: BotMessage, deliveryStatus: DeliveryStatus): BotMessage {
    return this.update(message, { deliveryStatus });
  }

  async available(id: number | null): Promise<boolean> {
    if (id === null) return false;
    const bot = await this.agents.get(id);
    return bot !== null && bot.archivedAt === null;
  }

  async sourceAgent(message: BotMessage): Promise<number | null> {
    const source = await this.sessions.get(message.sourceSessionId);
    const owner = message.parentId ? this.repo.get(message.parentId) : message;
    return source?.agentId === owner?.recipientId ? (source?.agentId ?? null) : null;
  }

  async context(source: string): Promise<BotPeerContext> {
    const peer = await this.sessions.peerContext(source);
    if (!peer || peer.agentId === null) reject('Bot messaging requires an active bot session');
    if (!(await this.available(peer.agentId))) reject('Source bot missing or archived');
    const session = await this.sessions.get(source);
    if (!session || session.agentId !== peer.agentId) reject('Source session ownership changed');
    const latest = await this.sessions.peerContext(source);
    return this.sameGeneration(peer, latest);
  }

  sameGeneration(peer: BotPeerContext, latest: BotPeerContext | null): BotPeerContext {
    if (!latest || latest.generation !== peer.generation || latest.agentId !== peer.agentId) {
      reject('Source session generation changed before admission');
    }
    return { ...latest };
  }

  async busyRecipient(id: number): Promise<boolean> {
    for (const session of await this.sessions.list()) {
      if (session.agentId !== id) continue;
      const peer = await this.sessions.peerContext(session.id);
      if (peer && busy.has(peer.status)) return true;
    }
    return false;
  }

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

  childrenOwed(id: string): boolean {
    return this.repo
      .list({ parentId: id })
      .some((child) => this.liveChild(child) || this.owedReport(child));
  }

  liveChild(child: BotMessage): boolean {
    return live.includes(child.status) && child.deliveryStatus !== 'disabled';
  }

  owedReport(child: BotMessage): boolean {
    return (
      ['completed', 'failed'].includes(child.status) &&
      ['pending', 'sending'].includes(child.deliveryStatus)
    );
  }

  rows(statuses: Array<MessageStatus>, deliveryStatuses: Array<DeliveryStatus>): Array<BotMessage> {
    return this.repo.list({ statuses, deliveryStatuses, childrenOnly: true });
  }
}
