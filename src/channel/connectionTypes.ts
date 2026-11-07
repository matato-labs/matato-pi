import type { JsonObject } from './jsonTypes.ts';

export type Provider = 'discord' | 'telegram';

export interface Connection {
  id: number;
  provider: Provider;
  label: string;
  secret_ref: string;
  bot_id: string | null;
  credential_fingerprint: string | null;
  enabled: boolean;
  mode: 'gateway' | 'polling';
  state: string;
  last_error: string | null;
  epoch: number;
  cursor: string | null;
  next_attempt_at: string | null;
  agent_id: number | null;
  allowed_sender_ids: Array<string>;
  allowed_destination_ids: Array<string>;
  config: JsonObject;
  inserted_at: string;
  updated_at: string;
}
