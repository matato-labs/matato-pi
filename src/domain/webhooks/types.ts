import type { Agent } from '../agents/index.ts';
import type { JsonValue, Sessions } from '../sessions/index.ts';

export type Webhook = {
  id: string;
  agent_id: number;
  session_id: string;
  name: string;
  instructions: string;
  enabled: boolean;
  inserted_at: string;
  updated_at: string;
};

export type WebhookRecord = Webhook & { token_hash: string };

export type WebhookInput = { name: string; instructions: string; enabled: boolean };

export type WebhookEvent = { event_id?: string; payload: JsonValue };

export type WebhooksRepository = {
  list(): Array<WebhookRecord>;
  get(id: string): WebhookRecord | null;
  create(input: WebhookInput & { id: string; agent_id: number; token_hash: string }): WebhookRecord;
  update(id: string, input: Partial<WebhookInput> & { token_hash?: string }): WebhookRecord;
  delete(id: string): void;
};

export type WebhooksOptions = {
  repository: WebhooksRepository;
  agents: { get(id: number): Agent | null };
  sessions: Pick<Sessions, 'submitTurn' | 'bySource'>;
};

export class WebhookError extends Error {
  constructor(readonly code: 'unauthorized' | 'disabled' | 'conflict') {
    super(`Webhook ${code}`);
  }
}
