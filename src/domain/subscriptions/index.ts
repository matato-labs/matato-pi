import { SubscriptionsController } from './service.ts';
import { jsonText, validateEvent } from './validation.ts';
import type { SubscriptionEvent, SubscriptionsOptions } from './types.ts';

export type {
  JsonValue,
  Subscription,
  SubscriptionRecord,
  SubscriptionInput,
  SubscriptionStatus,
  SubscriptionEvent,
  SubscriptionInboxEvent,
  SubscriptionsRepository,
  SubscriptionsOptions,
  SubscriptionRunnerStart,
  SubscriptionWorker,
} from './types.ts';

/** Validate and canonicalize producer content for durable identity checks. */
export function subscriptionEventContent(event: SubscriptionEvent): string {
  validateEvent(event);

  return jsonText({
    text: event.text,
    ...(event.checkpoint === undefined ? {} : { checkpoint: event.checkpoint }),
  });
}

/** Create subscriptions with caller-owned persistence and worker adapters. */
export function createSubscriptionsService(options: SubscriptionsOptions) {
  const service = new SubscriptionsController(options);

  return {
    start: service.start,
    close: service.close,
    list: service.list,
    get: service.get,
    create: service.create,
    update: service.update,
    delete: service.delete,
    stopOwner: service.stopOwner,
  };
}

export type SubscriptionsService = ReturnType<typeof createSubscriptionsService>;
