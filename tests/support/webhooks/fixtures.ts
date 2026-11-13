import type { WebhookEvent } from '../../../src/domain/webhooks/index.ts';
import type { WebhookInput, WebhookSecret } from '../../../src/shared/apiTypes.ts';
import type { TestBed } from '../testBed.ts';

type WebhookAttributes = Omit<WebhookInput, 'agent_id'>;

export function webhookInput(overrides: Partial<WebhookAttributes> = {}): WebhookAttributes {
  return {
    name: 'Flight alerts',
    instructions: 'Summarize flight changes.',
    enabled: true,
    ...overrides,
  };
}

export function webhookEvent(overrides: Partial<WebhookEvent> = {}): WebhookEvent {
  return { event_id: 'flight-123', payload: { departure: '15:00' }, ...overrides };
}

export function createWebhook(
  bed: TestBed,
  agentId: number,
  overrides: Partial<WebhookAttributes> = {},
): Promise<WebhookSecret> {
  return bed.json('/api/ui/webhooks', {
    method: 'POST',
    json: { agent_id: agentId, ...webhookInput(overrides) },
  });
}

export function deliverEvent(
  bed: TestBed,
  { webhook, token }: WebhookSecret,
  event = webhookEvent(),
): Promise<Response> {
  return bed.request(`/api/webhooks/${webhook.id}/events`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    json: { ...event },
  });
}

export interface EventReceipt {
  turn_id: string;
  session_id: string;
}
