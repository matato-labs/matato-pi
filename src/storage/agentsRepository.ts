import { randomBytes } from 'node:crypto';

import { and, asc, eq, isNull } from 'drizzle-orm';

import type { AgentsRepository } from '../domain/agents/index.ts';
import { DomainError, ValidationError } from '../domain/settings/index.ts';

import { type AppDatabase, sqlTimestamp } from './database.ts';
import { agents, botGroups, remoteSessions } from './schema.ts';

function insertAgent(db: AppDatabase['db'], attributes: Parameters<AgentsRepository['create']>[0]) {
  return db.transaction(
    (transaction) => {
      const now = sqlTimestamp();

      const agent = transaction
        .insert(agents)
        .values({ ...attributes, inserted_at: now, updated_at: now })
        .returning()
        .get();

      transaction
        .insert(remoteSessions)
        .values({
          id: randomBytes(9).toString('base64url'),
          name: agent.name,
          agent_id: agent.id,
          source: 'general',
          status: 'idle',
          inserted_at: now,
          updated_at: now,
        })
        .run();

      return agent;
    },
    { behavior: 'immediate' },
  );
}

/**
 * Creates the SQLite adapter for agents and their standing sessions.
 * @param database - Open application database.
 * @returns Agent persistence operations.
 */
export function createAgentsRepository({ db }: AppDatabase): AgentsRepository {
  const unique = <T>(operation: () => T): T => {
    try {
      return operation();
    } catch (error) {
      if (String(error).includes('bot_groups_name_index'))
        throw new ValidationError({ name: ['has already been taken'] });

      if (String(error).includes('UNIQUE constraint failed: agents.name'))
        throw new ValidationError({ name: ['has already been taken'] });

      throw error;
    }
  };

  return {
    listGroups: () =>
      db.select().from(botGroups).orderBy(asc(botGroups.name), asc(botGroups.id)).all(),

    getGroup: (id) => db.select().from(botGroups).where(eq(botGroups.id, id)).get() ?? null,

    createGroup: (name) => unique(() => db.insert(botGroups).values({ name }).returning().get()),

    /**
     * Lists agents in name and ID order.
     * @param includeArchived - Whether to include archived agents.
     * @returns Matching agent records.
     */
    list: (includeArchived) =>
      db
        .select()
        .from(agents)
        .where(
          and(isNull(agents.deleted_at), includeArchived ? undefined : isNull(agents.archived_at)),
        )
        .orderBy(asc(agents.name), asc(agents.id))
        .all(),

    /**
     * Finds an agent by ID.
     * @param id - Agent ID.
     * @returns The agent, or null when absent.
     */
    get: (id) =>
      db
        .select()
        .from(agents)
        .where(and(eq(agents.id, id), isNull(agents.deleted_at)))
        .get() ?? null,

    /**
     * Inserts an agent and its standing session in one immediate transaction.
     * @param attributes - Agent fields to persist.
     * @returns The inserted agent.
     * @throws {ValidationError} If the agent name is already taken.
     */
    create: (attributes) => unique(() => insertAgent(db, attributes)),

    /**
     * Updates an agent and its modification timestamp.
     * @param id - Agent ID.
     * @param attributes - Fields to change.
     * @returns The updated agent.
     * @throws {DomainError} If the agent does not exist.
     * @throws {ValidationError} If the name is already taken.
     */
    update: (id, attributes) =>
      unique(() => {
        const updated = db
          .update(agents)
          .set({ ...attributes, updated_at: sqlTimestamp() })
          .where(and(eq(agents.id, id), isNull(agents.deleted_at)))
          .returning()
          .get();

        if (!updated) throw new DomainError('not_found');

        return updated;
      }),

    /**
     * Marks an agent as archived without deleting its session.
     * @param id - Agent ID.
     * @returns The archived agent.
     * @throws {DomainError} If the agent does not exist.
     */
    archive(id) {
      const now = sqlTimestamp();

      const updated = db
        .update(agents)
        .set({ archived_at: now, updated_at: now })
        .where(and(eq(agents.id, id), isNull(agents.deleted_at)))
        .returning()
        .get();

      if (!updated) throw new DomainError('not_found');

      return updated;
    },
  };
}
