import { and, asc, eq, sql } from 'drizzle-orm';

import {
  subscriptionEventContent,
  type SubscriptionEvent,
  type SubscriptionRecord,
  type SubscriptionStatus,
  type SubscriptionsRepository,
} from '../domain/subscriptions/index.ts';
import type { TurnInput } from '../domain/sessions/index.ts';
import { DomainError } from '../domain/settings/index.ts';

import { type AppDatabase, sqlTimestamp } from './database.ts';
import { agents, subscriptionEvents, subscriptions } from './schema.ts';

const terminal = (status: string) => ['completed', 'failed', 'cancelled'].includes(status);
const eventIdentity = (id: string, eventId: string) =>
  and(eq(subscriptionEvents.subscription_id, id), eq(subscriptionEvents.event_id, eventId));

type Replacement = Pick<SubscriptionRecord, 'script_path' | 'artifact' | 'config' | 'enabled'>;

function subscriptionRecord(record: typeof subscriptions.$inferSelect): SubscriptionRecord {
  if (record.checkpoint !== null && typeof record.checkpoint !== 'string')
    throw new Error('Stored subscription checkpoint must be a string or null');

  return { ...record, checkpoint: record.checkpoint };
}

class SqliteSubscriptionsRepository implements SubscriptionsRepository {
  constructor(private readonly db: AppDatabase['db']) {}

  get = (id: string) => {
    const record = this.db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();

    return record ? subscriptionRecord(record) : null;
  };

  private required(id: string): SubscriptionRecord {
    const record = this.get(id);

    if (!record) throw new DomainError('not_found', 'Subscription not found');

    return record;
  }

  private assertAdmission(id: string, generation: number): void {
    const record = this.required(id);
    const agent = this.db.select().from(agents).where(eq(agents.id, record.agent_id)).get();

    if (
      record.generation !== generation ||
      !record.enabled ||
      !['running', 'starting'].includes(record.status)
    )
      throw new Error('Subscription generation is fenced');
    if (!agent || agent.archived_at || agent.deleted_at)
      throw new Error('Subscription owner is inactive');
  }

  list = (ownerId?: number) =>
    this.db
      .select()
      .from(subscriptions)
      .where(ownerId === undefined ? undefined : eq(subscriptions.agent_id, ownerId))
      .orderBy(asc(subscriptions.inserted_at), asc(subscriptions.id))
      .all()
      .map(subscriptionRecord);

  create = (record: SubscriptionRecord) =>
    subscriptionRecord(this.db.insert(subscriptions).values(record).returning().get());

  replace = (id: string, input: Replacement) =>
    this.db.transaction(
      () => {
        this.required(id);

        return subscriptionRecord(
          this.db
            .update(subscriptions)
            .set({
              ...input,
              generation: sql`${subscriptions.generation} + 1`,
              status: input.enabled ? 'stopped' : 'disabled',
              error: null,
              updated_at: sqlTimestamp(),
            })
            .where(eq(subscriptions.id, id))
            .returning()
            .get(),
        );
      },
      { behavior: 'immediate' },
    );

  fence = (id: string, status: SubscriptionStatus, error: string | null = null) =>
    this.db.transaction(
      () => {
        this.required(id);

        return subscriptionRecord(
          this.db
            .update(subscriptions)
            .set({
              generation: sql`${subscriptions.generation} + 1`,
              status,
              error,
              updated_at: sqlTimestamp(),
            })
            .where(eq(subscriptions.id, id))
            .returning()
            .get(),
        );
      },
      { behavior: 'immediate' },
    );

  state = (
    id: string,
    generation: number,
    status: SubscriptionStatus,
    error: string | null = null,
  ): void => {
    this.db
      .update(subscriptions)
      .set({ status, error, updated_at: sqlTimestamp() })
      .where(and(eq(subscriptions.id, id), eq(subscriptions.generation, generation)))
      .run();
  };

  delete = (id: string): void => {
    this.db.delete(subscriptions).where(eq(subscriptions.id, id)).run();
  };

  events = (id: string) =>
    this.db
      .select()
      .from(subscriptionEvents)
      .where(eq(subscriptionEvents.subscription_id, id))
      .orderBy(asc(subscriptionEvents.sequence))
      .all();

  accept = (id: string, generation: number, event: SubscriptionEvent, input: TurnInput) =>
    this.db.transaction(
      () => {
        this.assertAdmission(id, generation);
        const content = subscriptionEventContent(event);
        const existing = this.db
          .select()
          .from(subscriptionEvents)
          .where(eventIdentity(id, event.id))
          .get();

        if (existing) {
          if (existing.content !== content)
            throw new Error('Event id conflicts with accepted content');

          return existing;
        }
        const inbox = this.events(id);

        if (inbox.length >= 1000 || inbox.filter((item) => !item.resolved).length >= 100)
          throw new Error('Subscription inbox capacity exceeded (100 unresolved, 1000 total)');

        const saved = this.db
          .insert(subscriptionEvents)
          .values({
            subscription_id: id,
            event_id: event.id,
            content,
            input,
            source_key: `subscription:${id}:${event.id}`,
            turn_id: null,
            turn_status: null,
            resolved: false,
          })
          .returning()
          .get();

        if (event.checkpoint !== undefined)
          this.db
            .update(subscriptions)
            .set({ checkpoint: event.checkpoint, updated_at: sqlTimestamp() })
            .where(eq(subscriptions.id, id))
            .run();

        return saved;
      },
      { behavior: 'immediate' },
    );

  link = (id: string, eventId: string, turnId: string, status: string): void => {
    this.db
      .update(subscriptionEvents)
      .set({ turn_id: turnId, turn_status: status, resolved: terminal(status) })
      .where(and(eventIdentity(id, eventId), sql`${subscriptionEvents.turn_id} IS NULL`))
      .run();
  };

  turnState = (id: string, eventId: string, status: string): void => {
    this.db
      .update(subscriptionEvents)
      .set({ turn_status: status, resolved: terminal(status) })
      .where(eventIdentity(id, eventId))
      .run();
  };
}

/** SQLite inbox admission and checkpoint changes share one immediate transaction. */
export function createSubscriptionsRepository({ db }: AppDatabase): SubscriptionsRepository {
  return new SqliteSubscriptionsRepository(db);
}
