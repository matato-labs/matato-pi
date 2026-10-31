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
  constructor(readonly now: () => Date) {}
  get(id: string) {
    return this.sessions.get(id) ?? null;
  }
  list() {
    return [...this.sessions.values()];
  }
  listForAgent(agentId: number) {
    return this.list().filter((session) => session.agentId === agentId);
  }
  peerContext(id: string) {
    return this.contexts.get(id) ?? null;
  }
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
  open(id: string): void {
    if (!this.get(id)) throw new BotTurnRejectedError('Session not found');
    this.opened.push(id);
  }
  stop(id: string): void {
    this.stopped.push(id);
    const session = this.get(id);
    if (session) session.status = 'stopped';
    this.contexts.delete(id);
  }
  activeTurn(id: string): BotTurn | null {
    return (
      [...this.turns.values()].find(
        (turn) =>
          turn.sessionId === id &&
          ['dispatching', 'running', 'waiting', 'uncertain'].includes(turn.status),
      ) ?? null
    );
  }
  turnBySource(key: string): BotTurn | null {
    return this.turns.get(key) ?? null;
  }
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
  const row = (changes: Partial<BotMessage> = {}): BotMessage =>
    repo.insert({
      id: dependencies.newId(),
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
      insertedAt: now().toISOString(),
      updatedAt: now().toISOString(),
      ...changes,
    });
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
    advance: (milliseconds: number) => {
      time += milliseconds;
    },
  };
}
