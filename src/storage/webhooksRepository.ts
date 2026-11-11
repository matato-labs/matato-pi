import { and, asc, eq, sql } from 'drizzle-orm';

import type { WebhooksRepository } from '../domain/webhooks/index.ts';
import { DomainError } from '../domain/settings/index.ts';

import { type AppDatabase, sqlTimestamp } from './database.ts';
import { liveAgent } from './liveOwner.ts';
import { remoteSessions, webhooks } from './schema.ts';

const visible = sql.raw(liveAgent('webhooks.agent_id'));

/** Persist webhook capabilities without exposing their hashes through the domain API. */
export function createWebhooksRepository({ db }: AppDatabase): WebhooksRepository {
  return {
    list: () =>
      db
        .select()
        .from(webhooks)
        .where(visible)
        .orderBy(asc(webhooks.inserted_at), asc(webhooks.id))
        .all(),
    get: (id) =>
      db
        .select()
        .from(webhooks)
        .where(and(eq(webhooks.id, id), visible))
        .get() ?? null,
    create: (input) =>
      db.transaction(
        (transaction) => {
          const session = transaction
            .select()
            .from(remoteSessions)
            .where(
              and(
                eq(remoteSessions.agent_id, input.agent_id),
                sql.raw(liveAgent('remote_sessions.agent_id')),
              ),
            )
            .get();
          if (!session) throw new DomainError('not_found');
          const now = sqlTimestamp();
          return transaction
            .insert(webhooks)
            .values({ ...input, session_id: session.id, inserted_at: now, updated_at: now })
            .returning()
            .get();
        },
        { behavior: 'immediate' },
      ),
    update: (id, input) => {
      const record = db
        .update(webhooks)
        .set({ ...input, updated_at: sqlTimestamp() })
        .where(and(eq(webhooks.id, id), visible))
        .returning()
        .get();
      if (!record) throw new DomainError('not_found');
      return record;
    },
    delete: (id) => {
      db.delete(webhooks)
        .where(and(eq(webhooks.id, id), visible))
        .run();
    },
  };
}
