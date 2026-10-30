import type {
  BotMessage,
  BotPeerContext,
  BotProfile,
  MessageReceipt,
  MessageStatusParams,
  SendMessageParams,
  ThreadListing,
} from './types.js';
import { BotLedger } from './ledger.js';
import { busy, content, live, receipt, reject, validateStatus } from './validation.js';

type Admission = { owner: BotMessage; source: string; peer: BotPeerContext; params: SendMessageParams };

export class BotAdmission {
  constructor(readonly ledger: BotLedger) {}

  parent(source: string, peer: BotPeerContext): BotMessage {
    const running = this.ledger.repo.list({ sessionId: source, statuses: ['running'], childrenOnly: true });
    if (running.length > 1) reject('Source session has multiple running bot messages');
    if (running[0]) return running[0];
    const root = this.ledger.repo.list({ sourceSessionId: source, generation: peer.generation, parentId: null })[0];
    return (
      root ??
      this.ledger.insert({
        sourceSessionId: source,
        recipientId: peer.agentId!,
        generation: peer.generation,
        message: '',
        sessionId: source,
        threadMode: 'new',
        status: 'running',
        deliveryStatus: 'disabled',
      })
    );
  }

  async targets(params: SendMessageParams, sender: number): Promise<Array<BotProfile>> {
    const roster = (await this.ledger.agents.list()).filter((bot) => bot.archivedAt === null);
    const bots = params.bot_ids.map((id) => {
      const matches = roster.filter((bot) => String(bot.id) === id || bot.name === id);
      if (matches.length !== 1) reject('Missing, archived or ambiguous recipient');
      return matches[0]!;
    });
    if (bots.some((bot) => bot.id === sender)) reject('Cannot send a message to yourself');
    if (new Set(bots.map((bot) => bot.id)).size !== bots.length) reject('Targets must be distinct');
    return bots;
  }

  enqueue(admission: Admission, bot: BotProfile): BotMessage {
    const { owner, source, peer, params } = admission;
    const siblings = this.ledger.repo.list({ parentId: owner.id, recipientId: bot.id }).reverse();
    const text = content(params);
    const existing = siblings.find((message) => message.message === text);
    if (existing && !(params.rework && !live.includes(existing.status))) return existing;
    if (!params.rework && siblings.some((message) => message.status === 'completed')) {
      reject('Recipient already completed work; use rework=true for concrete additional work');
    }
    if (this.ledger.tree(owner).length >= 65) reject('Message budget (64)');
    return this.ledger.insert({
      parentId: owner.id,
      sourceSessionId: source,
      recipientId: bot.id,
      generation: peer.generation,
      message: text,
      threadMode: params.thread ?? 'standing',
      deliveryStatus: params.reply === 'none' ? 'disabled' : 'pending',
    });
  }

  async send(
    source: string,
    params: SendMessageParams,
    initial: BotPeerContext,
  ): Promise<{ messages: Array<MessageReceipt> }> {
    const bots = await this.targets(params, initial.agentId!);
    const current = await this.ledger.context(source);
    if (current.generation !== initial.generation || current.agentId !== initial.agentId) {
      reject('Source session generation changed before admission');
    }
    if (!busy.has(current.status)) reject('Bot messaging requires an active turn of a nonarchived bot');
    return this.ledger.repo.transaction(() => {
      const owner = this.parent(source, current);
      this.validateAncestors(owner, bots);
      const admission = { owner, source, peer: current, params };
      return { messages: bots.map((bot) => receipt(this.enqueue(admission, bot))) };
    });
  }

  validateAncestors(owner: BotMessage, bots: Array<BotProfile>): void {
    const ancestors = this.ledger.lineage(owner);
    if (ancestors.length >= 5) reject('Message depth limit (4)');
    const ids = new Set(ancestors.map((ancestor) => ancestor.recipientId));
    if (bots.some((bot) => ids.has(bot.id)))
      reject('Cannot send a message back to an ancestor; results return automatically');
  }

  async listBots(source: string) {
    const peer = await this.ledger.context(source);
    const bots = [];
    for (const bot of await this.ledger.agents.list()) {
      if (bot.id === peer.agentId || bot.archivedAt !== null) continue;
      bots.push({
        id: String(bot.id),
        name: bot.name,
        model: bot.model,
        team: null,
        status: (await this.ledger.busyRecipient(bot.id)) ? ('busy' as const) : ('idle' as const),
      });
    }
    return { bots };
  }

  async messageStatus(source: string, params: MessageStatusParams = {}) {
    await this.ledger.context(source);
    validateStatus(params);
    const messages = this.ledger.repo.list({ sourceSessionId: source, childrenOnly: true });
    return {
      messages: messages
        .filter((message) => (params.id === undefined ? live.includes(message.status) : message.id === params.id))
        .map(receipt),
    };
  }

  async listThreads(source: string): Promise<{ threads: Array<ThreadListing> }> {
    const peer = await this.ledger.context(source);
    const own = await this.ledger.sessions.listForAgent(peer.agentId!);
    const threads = new Map(own.map((session) => [session.id, session]));
    const opened = new Set(this.ledger.repo.list({ sourceSessionId: source }).map((message) => message.sessionId));
    for (const id of opened) {
      if (!id || threads.has(id)) continue;
      const session = await this.ledger.sessions.get(id);
      if (session) threads.set(id, session);
    }
    const messages = this.ledger.repo.list({ sourceSessionId: source, childrenOnly: true });
    return {
      threads: [...threads.values()].map((session) => ({
        id: session.id,
        name: session.name,
        agent_id: session.agentId,
        status: session.status,
        messages: messages.filter((message) => message.sessionId === session.id).map(receipt),
      })),
    };
  }
}
