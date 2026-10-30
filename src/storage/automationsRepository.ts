import { randomBytes } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { AutomationsRepository } from '../domain/automations/index.js';
import { DomainError, ValidationError } from '../domain/settings/index.js';
import { type AppDatabase, sqlTimestamp } from './database.js';
import { automations, remoteSessions } from './schema.js';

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
    list: () => db.select().from(automations).orderBy(asc(automations.id)).all(),
    get: (id) => db.select().from(automations).where(eq(automations.id, id)).get() ?? null,
    createWithSession: (attributes) =>
      unique(() =>
        db.transaction(
          (transaction) => {
            const now = sqlTimestamp(new Date(), false);
            const sessionId = randomBytes(9).toString('base64url');
            transaction
              .insert(remoteSessions)
              .values({
                id: sessionId,
                name: attributes.job_name,
                agent_id: attributes.agent_id,
                source: 'automation',
                status: 'idle',
                inserted_at: now,
                updated_at: now,
              })
              .run();
            return transaction
              .insert(automations)
              .values({ ...attributes, session_id: sessionId, inserted_at: now, updated_at: now })
              .returning()
              .get();
          },
          { behavior: 'immediate' },
        ),
      ),
    update: (id, attributes) =>
      unique(() => {
        const { agent_id: agentId, ...mutable } = attributes;
        // Defense in depth for callers of the adapter: never transfer existing ownership.
        const record = db.select().from(automations).where(eq(automations.id, id)).get();
        if (!record) throw new DomainError('not_found');
        if (record.agent_id !== agentId) throw new ValidationError({ agent_id: ['cannot be changed'] });
        return db
          .update(automations)
          .set({ ...mutable, updated_at: sqlTimestamp(new Date(), false) })
          .where(eq(automations.id, id))
          .returning()
          .get();
      }),
    // Only the job is removed; its session/transcript and active execution remain owned by sessions.
    delete: (id) => db.delete(automations).where(eq(automations.id, id)).returning().get() ?? null,
  };
}
