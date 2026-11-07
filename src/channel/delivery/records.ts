import type { JsonObject } from '../jsonTypes.ts';

export interface DeliveryAttempt {
  state: string;
  error: string | null;
  inserted_at: string | null;
  updated_at: string | null;
}

export interface DeliveryPart {
  position: number;
  text: string;
  payload: JsonObject;
  state: string;
  attempts: number;
  message_key: string | null;
  history: Array<DeliveryAttempt>;
  inserted_at: string | null;
  updated_at: string | null;
}

export interface Delivery {
  id: number;
  connection_id: number;
  binding_id: number | null;
  source_key: string;
  purpose: string;
  connection_epoch: number;
  binding_epoch: number | null;
  destination: JsonObject;
  state: string;
  operation: string;
  error: string | null;
  parts: Array<DeliveryPart>;
  current_part: number;
  inserted_at: string;
  updated_at: string;
}
