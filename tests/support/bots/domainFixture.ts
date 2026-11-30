import { randomUUID } from 'node:crypto';

import { test as base, vi } from 'vitest';

import {
  createBotMessages,
  type BotMessagesDependencies,
  type BotPeerContext,
  type BotSessionsPort,
  type BotTurn,
} from '../../../src/domain/botMessages/index.ts';
import type { Turn } from '../../../src/domain/sessions/index.ts';
import { openDatabase } from '../../../src/storage/database.ts';
import { createRepositories } from '../../../src/storage/repositories.ts';

function botTurn(turn: Turn): BotTurn {
  return {
    id: turn.id,
    sessionId: turn.session_id,
    sourceKey: turn.source_key,
    sourceKind: turn.source_kind,
    input: turn.input,
    status: turn.status,
    result: turn.result,
    error: turn.error,
    response: turn.response ? { success: turn.response.success } : null,
    insertedAt: turn.inserted_at,
    updatedAt: turn.updated_at,
  };
}

function createSessionPort(
  repositories: ReturnType<typeof createRepositories>,
  peer: BotPeerContext,
  sourceId: string,
): BotSessionsPort {
  const enqueue = (sessionId: string, message: string, key: string, kind: Turn['source_kind']) =>
    botTurn(
      repositories.sessions.enqueue({
        id: randomUUID(),
        session_id: sessionId,
        source_key: key,
        source_kind: kind,
        input: { message },
        status: 'queued',
        result: null,
        response: null,
        error: null,
        started_at: null,
        inserted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
    );
  const source = enqueue(sourceId, 'Delegate research.', 'web:source', 'web');
  repositories.sessions.changeTurn(source.id, { status: 'running' }, ['queued']);
  const sessionRecords = repositories.sessions.list().map((session) => ({
    ...session,
    agentId: session.agent_id,
  }));
  const sessions: BotSessionsPort = {
    get: (id) => sessionRecords.find((session) => session.id === id) ?? null,
    list: () => sessionRecords,
    listForAgent: (id) => sessionRecords.filter((session) => session.agentId === id),
    createForAgent: (id) => repositories.sessions.forAgent(id)!.id,
    open: () => {},
    peerContext: (id) =>
      id === sourceId
        ? { ...peer }
        : {
            agentId: sessionRecords.find((session) => session.id === id)?.agentId ?? null,
            generation: id,
            status: 'idle',
          },
    activeTurn: (id) => {
      const turn = repositories.sessions.turns(id).find((turn) => turn.status === 'running');
      return turn ? botTurn(turn) : null;
    },
    submitTurn: vi.fn<BotSessionsPort['submitTurn']>((id, input, source) => ({
      turn: enqueue(id, input.message, source.key, source.kind),
    })),
    turnBySource: (key) => {
      const turn = repositories.sessions.bySource(key);
      return turn ? botTurn(turn) : null;
    },
    retryRejectedTurn: () => {
      throw new Error('Unexpected rejected durable turn');
    },
  };

  return sessions;
}

function createDomainFixture() {
  const database = openDatabase(':memory:');
  const repositories = createRepositories(database);
  const profiles = ['Sender', 'Recipient', 'Specialist'].map((name) =>
    repositories.agents.create({
      name,
      instructions: '',
      model: null,
      thinking_level: null,
      role: null,
      avatar_ref: null,
      bot_group_id: null,
      is_main: false,
    }),
  );
  const [sender, recipient, specialist] = profiles.map((agent) => ({
    agent,
    session: repositories.sessions.forAgent(agent.id)!,
  }));
  const peer: BotPeerContext = {
    agentId: sender.agent.id,
    generation: 'generation1',
    status: 'working',
  };
  const sessions = createSessionPort(repositories, peer, sender.session.id);
  const dependencies: BotMessagesDependencies = {
    repository: repositories.botMessages,
    agents: {
      get: (id) => {
        const profile = profiles.find((profile) => profile.id === id);
        return profile ? { ...profile, archivedAt: profile.archived_at } : null;
      },
      list: () => profiles.map((profile) => ({ ...profile, archivedAt: profile.archived_at })),
    },
    sessions,
  };
  const service = createBotMessages(dependencies);
  const send = () =>
    service.sendMessage(sender.session.id, {
      bot_ids: [String(recipient.agent.id)],
      message: 'Research Berlin museums.',
    });

  return {
    database,
    repositories,
    sender,
    recipient,
    specialist,
    peer,
    sessions,
    dependencies,
    service,
    send,
  };
}

export type BotDomainFixture = ReturnType<typeof createDomainFixture>;

export const domainTest = base.extend<{ bots: BotDomainFixture }>({
  bots: async ({ task: _task }, use) => {
    const bots = createDomainFixture();
    try {
      await use(bots);
    } finally {
      bots.database.close();
    }
  },
});
