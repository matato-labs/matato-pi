import { afterEach } from 'vitest';

import { openDatabase } from '../src/storage/database.js';
import { createBotMessagesRepository } from '../src/storage/botMessagesRepository.js';
import {
  BotTurnRejectedError,
  createBotMessages,
  type AssistantReply,
  type BotMessage,
  type BotPeerContext,
  type BotProfile,
  type BotSession,
  type BotSessionsPort,
  type BotTurn,
  type SubmitResult,
} from '../src/domain/botMessages/index.js';

export class SessionFixture implements BotSessionsPort {
  sessions = new Map<string, BotSession>([
    ['source', { id: 'source', name: 'Source', agentId: 1, status: 'working' }],
  ]);
  contexts = new Map<string, BotPeerContext>([
    ['source', { agentId: 1, generation: 'generation1', status: 'working' }],
  ]);
  turns = new Map<string, BotTurn>();
  submitted: Array<{ sessionId: string; message: string; key: string }> = [];
  opened: Array<string> = [];
  stopped: Array<string> = [];
  retries: Array<string> = [];
  submissionFailure: Error | null = null;
  handleNext = false;

  /**
   * Creates in-memory session controls with a test clock.
   * @param now - Clock used to timestamp submitted and completed turns.
   */
  constructor(readonly now: () => Date) {}

  /**
   * Looks up a fixture session.
   * @param id - Session ID.
   * @returns The stored session, or null when absent.
   */
  get(id: string) {
    return this.sessions.get(id) ?? null;
  }

  /**
   * Lists fixture sessions in insertion order.
   * @returns Stored sessions without copying their records.
   */
  list() {
    return [...this.sessions.values()];
  }

  /**
   * Lists sessions owned by an agent.
   * @param agentId - Owning agent ID.
   * @returns Matching fixture sessions.
   */
  listForAgent(agentId: number) {
    return this.list().filter((session) => session.agentId === agentId);
  }

  /**
   * Reads a fixture session's runtime context.
   * @param id - Session ID.
   * @returns The context, or null when unavailable.
   */
  peerContext(id: string) {
    return this.contexts.get(id) ?? null;
  }

  /**
   * Reuses an agent's fixture session or creates an idle session.
   * @param agentId - Owning agent ID.
   * @returns The reused or created session ID.
   */
  createForAgent(agentId: number): string {
    const existing = this.list().find((session) => session.agentId === agentId);

    if (existing) return existing.id;

    const id = `session${this.sessions.size + 1}`;

    this.sessions.set(id, {
      id,
      agentId,
      name: `Bot ${agentId}`,
      status: 'idle',
    });
    this.contexts.set(id, {
      agentId,
      generation: `generation${id}`,
      status: 'idle',
    });

    return id;
  }

  /**
   * Records a request to open an existing fixture session.
   * @param id - Session ID.
   * @throws {BotTurnRejectedError} If the session does not exist.
   */
  open(id: string): void {
    if (!this.get(id)) throw new BotTurnRejectedError('Session not found');

    this.opened.push(id);
  }

  /**
   * Records shutdown, stops an existing session, and removes its runtime context.
   * @param id - Session ID, which may be absent.
   */
  stop(id: string): void {
    this.stopped.push(id);

    const session = this.get(id);

    if (session) session.status = 'stopped';

    this.contexts.delete(id);
  }

  /**
   * Finds a session's first active or uncertain turn.
   * @param id - Session ID.
   * @returns The matching turn, or null when none exists.
   */
  activeTurn(id: string): BotTurn | null {
    return (
      [...this.turns.values()].find(
        (turn) =>
          turn.sessionId === id &&
          ['dispatching', 'running', 'waiting', 'uncertain'].includes(turn.status),
      ) ?? null
    );
  }

  /**
   * Finds a turn by its deduplication key.
   * @param key - Source key used during submission.
   * @returns The stored turn, or null when absent.
   */
  turnBySource(key: string): BotTurn | null {
    return this.turns.get(key) ?? null;
  }

  /**
   * Records submission and reuses or queues a turn unless handled by the fixture.
   * @param sessionId - Target session ID.
   * @param input - Message to submit.
   * @param source - Deduplication key and source kind.
   * @returns The existing or queued turn, or a handled disposition.
   * @throws If a configured failure occurs or a source key has different input.
   */
  submitTurn(
    sessionId: string,
    input: { message: string },
    source: { key: string; kind: string },
  ): SubmitResult {
    if (this.submissionFailure) throw this.submissionFailure;

    this.submitted.push({ sessionId, message: input.message, key: source.key });

    if (this.handleNext) {
      this.handleNext = false;

      return { disposition: 'handled' };
    }

    const existing = this.turns.get(source.key);

    if (existing) {
      if (
        existing.sessionId !== sessionId ||
        existing.input.message !== input.message ||
        existing.sourceKind !== source.kind
      ) {
        throw new BotTurnRejectedError('Turn source key already used for different input');
      }

      return { turn: existing };
    }

    const turn: BotTurn = {
      id: `turn${this.turns.size + 1}`,
      sessionId,
      sourceKey: source.key,
      sourceKind: source.kind,
      input,
      status: 'queued',
      result: null,
      error: null,
      response: null,
      insertedAt: new Date(this.now().getTime() + this.turns.size).toISOString(),
      updatedAt: this.now().toISOString(),
    };

    this.turns.set(source.key, turn);

    return { turn };
  }

  /**
   * Marks an existing turn and its session as working.
   * @param key - Source key for a turn whose session exists.
   */
  startTurn(key: string): void {
    const turn = this.turns.get(key)!;

    turn.status = 'running';
    this.contexts.set(turn.sessionId, {
      agentId: this.get(turn.sessionId)!.agentId,
      generation: turn.id,
      status: 'working',
    });
    this.get(turn.sessionId)!.status = 'working';
  }

  /**
   * Settles an existing turn and session; missing completed output becomes a failure.
   * @param key - Source key for a turn whose session exists.
   * @param result - Assistant reply, or null to simulate missing output.
   * @param status - Requested terminal turn status; defaults to completed.
   */
  finish(
    key: string,
    result: AssistantReply | null = {
      role: 'assistant',
      content: 'specialist answer',
      stopReason: 'stop',
    },
    status: BotTurn['status'] = 'completed',
  ): void {
    const turn = this.turns.get(key)!;

    turn.status = result === null && status === 'completed' ? 'failed' : status;
    turn.result = result;
    turn.error = result === null ? 'Turn ended without assistant output' : null;
    turn.updatedAt = this.now().toISOString();
    this.get(turn.sessionId)!.status = 'settled';
    this.contexts.set(turn.sessionId, {
      agentId: this.get(turn.sessionId)!.agentId,
      generation: turn.id,
      status: 'settled',
    });
  }

  /**
   * Requeues an existing explicitly rejected turn and clears its failure.
   * @param id - Existing turn ID.
   * @throws If the turn is not failed with an explicit unsuccessful response.
   */
  retryRejectedTurn(id: string): void {
    const turn = [...this.turns.values()].find((entry) => entry.id === id)!;

    if (turn.status !== 'failed' || turn.response?.success !== false)
      throw new Error('Only explicitly rejected turns may be retried');

    this.retries.push(id);
    turn.status = 'queued';
    turn.response = null;
    turn.error = null;
  }
}

const cleanup: Array<() => void> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0)) close();
});

function messageRow(id: string, timestamp: string, changes: Partial<BotMessage>): BotMessage {
  return {
    id,
    parentId: null,
    sourceSessionId: 'source',
    recipientId: 1,
    sessionId: 'source',
    generation: 'generation1',
    message: '',
    threadMode: 'new',
    status: 'running',
    result: null,
    started: false,
    deliveryStatus: 'disabled',
    insertedAt: timestamp,
    updatedAt: timestamp,
    ...changes,
  };
}

/**
 * Creates bot messaging with an in-memory database and controlled sessions.
 * @returns The service, repositories, session controls, and test clock.
 */
export function fixture() {
  const database = openDatabase(':memory:');

  cleanup.push(database.close);

  const repo = createBotMessagesRepository(database);
  let time = Date.parse('2026-01-01T00:00:00Z');
  let ids = 0;
  const now = () => new Date(time);
  const sessions = new SessionFixture(now);
  const profiles = new Map<number, BotProfile>([
    [1, { id: 1, name: 'Sender', model: 'sourceModel', archivedAt: null }],
    [2, { id: 2, name: 'Recipient', model: 'targetModel', archivedAt: null }],
    [3, { id: 3, name: 'Third', model: null, archivedAt: null }],
  ]);
  const agents = {
    get: (id: number) => profiles.get(id) ?? null,
    list: () => [...profiles.values()],
  };
  const dependencies = {
    repository: repo,
    sessions,
    agents,
    now,
    newId: () => `message${String(++ids).padStart(4, '0')}`,
  };
  const service = createBotMessages(dependencies);

  /**
   * Inserts a running message with overridable fixture defaults.
   * @param changes - Fields to override, including generated IDs and timestamps.
   * @returns The persisted message.
   */
  const row = (changes: Partial<BotMessage> = {}): BotMessage =>
    repo.insert(messageRow(dependencies.newId(), now().toISOString(), changes));

  /**
   * Sends a message from the source session to bot 2 unless overridden.
   * @param message - Message text; defaults to Question.
   * @param extra - Overrides for recipient IDs and other send options.
   * @returns The first recipient's send result.
   */
  const send = async (
    message = 'Question',
    extra: Partial<Parameters<typeof service.sendMessage>[1]> = {},
  ) => {
    const response = await service.sendMessage('source', {
      bot_ids: ['2'],
      message,
      ...extra,
    });

    return response.messages[0]!;
  };

  /**
   * Settles a bot-message turn and runs delivery processing.
   * @param id - Existing bot-message ID.
   * @param result - Assistant output; undefined uses the fixture's default reply.
   * @param status - Requested turn status; defaults to completed.
   * @returns The updated persisted message.
   */
  const complete = async (
    id: string,
    result?: AssistantReply | null,
    status?: BotTurn['status'],
  ) => {
    sessions.finish(`bot-message:${id}`, result, status);
    await service.tick();

    return repo.get(id)!;
  };

  return {
    database,
    repo,
    sessions,
    profiles,
    dependencies,
    service,
    row,
    send,
    complete,
    /**
     * Advances the shared fixture clock without running workers.
     * @param milliseconds - Duration to add to the current time.
     */
    advance: (milliseconds: number) => {
      time += milliseconds;
    },
  };
}
