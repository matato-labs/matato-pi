import { and, asc, eq, sql } from 'drizzle-orm';

import type { AutomationsRepository } from '../domain/automations/index.ts';
import { DomainError, ValidationError } from '../domain/settings/index.ts';

import { type AppDatabase, sqlTimestamp } from './database.ts';
import { automations, remoteSessions } from './schema.ts';
import { liveAgent, liveSession } from './liveOwner.ts';

const visible = sql.raw(
  `${liveAgent('automations.agent_id')} AND ${liveSession('automations.session_id')}`,
);

/**
 * Creates the SQLite adapter for automation jobs.
 * @param database - Open application database.
 * @returns Automation persistence operations.
 */
export function createAutomationsRepository({ db }: AppDatabase): AutomationsRepository {
  const unique = <T>(operation: () => T): T => {
    try {
      return operation();
    } catch (error) {
      if (String(error).includes('UNIQUE constraint failed: automations.job_name'))
        throw new ValidationError({ job_name: ['has already been taken'] });

      throw error;
    }
  };

  return {
    /**
     * Lists jobs in ID order.
     * @returns All automation records.
     */
    list: () => db.select().from(automations).where(visible).orderBy(asc(automations.id)).all(),

    /**
     * Finds a job by ID.
     * @param id - Automation ID.
     * @returns The job, or null when absent.
     */
    get: (id) =>
      db
        .select()
        .from(automations)
        .where(and(eq(automations.id, id), visible))
        .get() ?? null,

    /**
     * Inserts a job linked to its agent's existing session atomically.
     * @param attributes - Job fields, including its owning agent.
     * @returns The inserted job.
     * @throws {DomainError} If the agent has no session.
     * @throws {ValidationError} If the job name is already taken.
     */
    createWithSession: (attributes) =>
      unique(() =>
        db.transaction(
          (transaction) => {
            const now = sqlTimestamp();

            const session = transaction
              .select()
              .from(remoteSessions)
              .where(
                and(
                  eq(remoteSessions.agent_id, attributes.agent_id),
                  sql`${remoteSessions.source} NOT IN ('automation', 'history')`,
                  sql.raw(liveAgent('remote_sessions.agent_id')),
                ),
              )
              .get();

            if (!session) throw new DomainError('not_found');

            return transaction
              .insert(automations)
              .values({
                ...attributes,
                session_id: session.id,
                inserted_at: now,
                updated_at: now,
              })
              .returning()
              .get();
          },
          { behavior: 'immediate' },
        ),
      ),

    /**
     * Updates a job without allowing ownership changes.
     * @param id - Automation ID.
     * @param attributes - Job fields with the unchanged owning agent ID.
     * @returns The updated job.
     * @throws {DomainError} If the job does not exist.
     * @throws {ValidationError} If ownership changes or the job name is already taken.
     */
    update: (id, attributes) =>
      unique(() => {
        const { agent_id: agentId, ...mutable } = attributes;

        // Defense in depth for callers of the adapter: never transfer existing ownership.
        const record = db
          .select()
          .from(automations)
          .where(and(eq(automations.id, id), visible))
          .get();

        if (!record) throw new DomainError('not_found');
        if (record.agent_id !== agentId)
          throw new ValidationError({ agent_id: ['cannot be changed'] });

        return db
          .update(automations)
          .set({ ...mutable, updated_at: sqlTimestamp() })
          .where(eq(automations.id, id))
          .returning()
          .get();
      }),

    /**
     * Removes only the job, preserving its session, transcript, and active execution.
     * @param id - Automation ID.
     * @returns The removed job, or null when absent.
     */
    delete: (id) =>
      db
        .delete(automations)
        .where(and(eq(automations.id, id), visible))
        .returning()
        .get() ?? null,
  };
}
