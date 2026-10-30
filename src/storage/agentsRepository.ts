import { randomBytes } from 'node:crypto';
import { asc, eq, isNull } from 'drizzle-orm';
import type { AgentsRepository } from '../domain/agents/index.js';
import { DomainError, ValidationError } from '../domain/settings/index.js';
import { type AppDatabase, sqlTimestamp } from './database.js';
import { agents, remoteSessions } from './schema.js';

export function createAgentsRepository({ db }: AppDatabase): AgentsRepository {
  const unique = <T>(operation: () => T): T => {
    try {
      return operation();
    } catch (error) {
      if (String(error).includes('UNIQUE constraint failed: agents.name'))
        throw new ValidationError({ name: ['has already been taken'] });
      throw error;
    }
  };
  return {
    list: (includeArchived) =>
      db
        .select()
        .from(agents)
        .where(includeArchived ? undefined : isNull(agents.archived_at))
        .orderBy(asc(agents.name), asc(agents.id))
        .all(),
    get: (id) => db.select().from(agents).where(eq(agents.id, id)).get() ?? null,
    create: (attributes) =>
      unique(() =>
        db.transaction(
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
        ),
      ),
    update: (id, attributes) =>
      unique(() => {
        const updated = db
          .update(agents)
          .set({ ...attributes, updated_at: sqlTimestamp() })
          .where(eq(agents.id, id))
          .returning()
          .get();
        if (!updated) throw new DomainError('not_found');
        return updated;
      }),
    archive(id) {
      const now = sqlTimestamp();
      const updated = db
        .update(agents)
        .set({ archived_at: now, updated_at: now })
        .where(eq(agents.id, id))
        .returning()
        .get();
      if (!updated) throw new DomainError('not_found');
      return updated;
    },
  };
}
