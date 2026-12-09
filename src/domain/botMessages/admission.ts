import type {
  BotMessage,
  BotPeerContext,
  BotProfile,
  BotTurn,
  MessageReceipt,
  MessageStatusParams,
  SendMessageParams,
  ThreadListing,
} from './types.ts';

import { botTaskPrompt } from '../../prompt.ts';

import { BotLedger } from './ledger.ts';

import { busy, live, receipt, reject, validateStatus } from './validation.ts';

type Admission = {
  owner: BotMessage;
  source: string;
  peer: BotPeerContext;
  params: SendMessageParams;
  sourceTurn: BotTurn | null;
};

export class BotAdmission {
  /**
   * Bind the ledger used for validated message admission.
   * @param ledger - The shared messaging ledger.
   */
  constructor(readonly ledger: BotLedger) {}

  /**
   * Resolve the source message owning the currently admitted turn.
   * @param source - The source session ID.
   * @param turn - The admitted source turn, if known.
   * @returns The owning bot message, or null for a non-message turn.
   * @throws BotMessagingError if running-message ownership is ambiguous or uncertain.
   */
  executing(source: string, turn: BotTurn | null): BotMessage | null {
    const running = this.ledger.repo.list({
      sessionId: source,
      statuses: ['running'],
      childrenOnly: true,
    });

    if (running.length > 1) reject('Source session has multiple running bot messages');

    if (!turn) {
      if (running.length) reject('Source turn ownership is uncertain');

      return null;
    }

    return this.admittedOwner(source, turn);
  }

  /**
   * Validate a running source turn and resolve its bot-message owner.
   * @param source - The source session ID.
   * @param turn - The admitted source turn.
   * @returns The owning message, or null for another source kind.
   * @throws BotMessagingError if turn or message ownership is uncertain.
   */
  admittedOwner(source: string, turn: BotTurn): BotMessage | null {
    if (turn.sessionId !== source || !['running', 'waiting'].includes(turn.status)) {
      reject('Bot messaging requires a running source turn with certain ownership');
    }

    if (!['bot_message', 'bot_result'].includes(turn.sourceKind)) return null;

    const owner = this.turnOwner(turn);

    if (!owner || owner.sessionId !== source || owner.status !== 'running') {
      reject('Source turn ownership is uncertain');
    }

    return owner;
  }

  /**
   * Resolve a bot-message turn or child-result continuation to its owner.
   * @param turn - The turn whose source key identifies a message.
   * @returns The owning message, or null if the key or ownership does not match.
   */
  turnOwner(turn: BotTurn): BotMessage | null {
    const prefix = turn.sourceKind === 'bot_message' ? 'bot-message:' : 'bot-result:';

    if (!turn.sourceKey.startsWith(prefix)) return null;

    const message = this.ledger.repo.get(turn.sourceKey.slice(prefix.length));

    if (!message || turn.sourceKind === 'bot_message') return message;

    if (message.sourceSessionId !== turn.sessionId || !message.parentId) return null;

    return this.ledger.repo.get(message.parentId);
  }

  /**
   * Reuse the executing owner or create a generation-scoped root message.
   * @param source - The source session ID.
   * @param peer - The verified source context.
   * @param executing - The current message owner, or null for a root request.
   * @returns The parent message for new children.
   * @throws BotMessagingError if the executing owner changed before admission.
   */
  parent(source: string, peer: BotPeerContext, executing: BotMessage | null): BotMessage {
    if (executing) {
      const owner = this.ledger.repo.get(executing.id);

      if (owner?.status !== 'running' || owner.recipientId !== peer.agentId) {
        reject('Source turn ownership changed before admission');
      }

      return owner;
    }

    const root = this.ledger.repo.list({
      sourceSessionId: source,
      generation: peer.generation,
      parentId: null,
    })[0];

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

  /**
   * Resolve distinct, active recipients by ID or exact name.
   * @param params - The requested recipient identifiers.
   * @param sender - The source agent ID.
   * @returns The resolved recipient profiles.
   * @throws BotMessagingError for missing, ambiguous, duplicate, archived, or self targets.
   */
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

  /**
   * Deduplicate or persist a child message within the admission transaction.
   * @param admission - The verified source, parent, parameters, and source turn.
   * @param bot - The resolved recipient.
   * @returns The existing or newly inserted child.
   * @throws BotMessagingError for missing rework intent or an exhausted tree budget.
   */
  enqueue(admission: Admission, bot: BotProfile): BotMessage {
    const { owner, source, peer, params, sourceTurn } = admission;
    const siblings = this.ledger.repo.list({ parentId: owner.id, recipientId: bot.id }).reverse();
    const text = botTaskPrompt(params);
    const existing = siblings.find((message) => message.message === text);

    if (existing && !(params.rework && !live.includes(existing.status))) return existing;

    if (!params.rework && siblings.some((message) => message.status === 'completed')) {
      reject('Recipient already completed work; use rework=true for concrete additional work');
    }

    if (this.ledger.tree(owner).length >= 65) reject('Message budget (64)');

    return this.ledger.insert(
      {
        parentId: owner.id,
        sourceSessionId: source,
        recipientId: bot.id,
        generation: peer.generation,
        message: text,
        threadMode: params.thread ?? 'standing',
        deliveryStatus: params.reply === 'none' ? 'disabled' : 'pending',
      },
      sourceTurn,
    );
  }

  /**
   * Recheck source ownership and atomically admit validated recipient messages.
   * @param source - The source session ID.
   * @param params - The validated send-message parameters.
   * @param initial - The peer context captured before serialization.
   * @returns The admitted message receipts.
   * @throws BotMessagingError for stale ownership, unavailable targets, or tree limits.
   */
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

    if (!busy.has(current.status))
      reject('Bot messaging requires an active turn of a nonarchived bot');

    const sourceTurn = await this.ledger.sessions.activeTurn(source);
    const latest = this.ledger.sameGeneration(
      current,
      await this.ledger.sessions.peerContext(source),
    );

    if (!busy.has(latest.status))
      reject('Bot messaging requires an active turn of a nonarchived bot');

    const executing = this.executing(source, sourceTurn);

    if (!sourceTurn && this.ledger.onMessageQueued && params.reply !== 'none') {
      reject('Bot messaging requires a durable active source turn');
    }

    return this.ledger.repo.transaction(() => {
      const owner = this.parent(source, current, executing);

      this.validateAncestors(owner, bots);

      const admission = { owner, source, peer: current, params, sourceTurn };

      return { messages: bots.map((bot) => receipt(this.enqueue(admission, bot))) };
    });
  }

  /**
   * Enforce message depth and prevent sending work back to an ancestor.
   * @param owner - The proposed parent message.
   * @param bots - The resolved recipients.
   * @throws BotMessagingError for excessive depth, ancestor recipients, or invalid lineage.
   */
  validateAncestors(owner: BotMessage, bots: Array<BotProfile>): void {
    const ancestors = this.ledger.lineage(owner);

    if (ancestors.length >= 5) reject('Message depth limit (4)');

    const ids = new Set(ancestors.map((ancestor) => ancestor.recipientId));

    if (bots.some((bot) => ids.has(bot.id)))
      reject('Cannot send a message back to an ancestor; results return automatically');
  }

  /**
   * List active peers with their current busy status.
   * @param source - The source session ID.
   * @returns The available bots, excluding the source bot.
   * @throws BotMessagingError if the source context is invalid.
   */
  async listBots(source: string) {
    const peer = await this.ledger.context(source);
    const bots = [];

    for (const bot of await this.ledger.agents.list()) {
      if (bot.id === peer.agentId || bot.archivedAt !== null) continue;

      bots.push({
        id: String(bot.id),
        name: bot.name,
        role: bot.role,
        model: bot.model,
        team: null,
        status: (await this.ledger.busyRecipient(bot.id)) ? ('busy' as const) : ('idle' as const),
      });
    }

    return { bots };
  }

  /**
   * Read visible source-session receipts without long polling.
   * @param source - The source session ID.
   * @param params - An optional message ID and zero wait duration.
   * @returns The selected receipt, or all live receipts when no ID is given.
   * @throws BotMessagingError for an invalid source context or query.
   */
  async messageStatus(source: string, params: MessageStatusParams = {}) {
    await this.ledger.context(source);
    validateStatus(params);

    const messages = this.ledger.repo.list({
      sourceSessionId: source,
      childrenOnly: true,
    });

    return {
      messages: messages
        .filter((message) =>
          params.id === undefined ? live.includes(message.status) : message.id === params.id,
        )
        .map(receipt),
    };
  }

  /**
   * List the source bot sessions and threads opened by its messages.
   * @param source - The source session ID.
   * @returns The visible threads and their message receipts.
   * @throws BotMessagingError if the source context is invalid.
   */
  async listThreads(source: string): Promise<{ threads: Array<ThreadListing> }> {
    const peer = await this.ledger.context(source);
    const own = await this.ledger.sessions.listForAgent(peer.agentId!);
    const threads = new Map(own.map((session) => [session.id, session]));
    const opened = new Set(
      this.ledger.repo.list({ sourceSessionId: source }).map((message) => message.sessionId),
    );

    for (const id of opened) {
      if (!id || threads.has(id)) continue;

      const session = await this.ledger.sessions.get(id);

      if (session) threads.set(id, session);
    }

    const messages = this.ledger.repo.list({
      sourceSessionId: source,
      childrenOnly: true,
    });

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
