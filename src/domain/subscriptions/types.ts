import type { JsonValue, TurnInput } from '../sessions/index.ts';

export type { JsonValue } from '../sessions/index.ts';

export type SubscriptionInput = { scriptPath: string; config: JsonValue; enabled?: boolean };
export type SubscriptionStatus = 'disabled' | 'starting' | 'running' | 'stopped' | 'failed';

export type SubscriptionRecord = {
  id: string;
  agent_id: number;
  script_path: string;
  artifact: string;
  config: JsonValue;
  generation: number;
  enabled: boolean;
  status: SubscriptionStatus;
  error: string | null;
  checkpoint: string | null;
  inserted_at: string;
  updated_at: string;
};

export type Subscription = SubscriptionRecord & {
  backlog: { pending: number; unresolved: number; total: number; uncertain: number };
  linked_turns: Array<{ event_id: string; turn_id: string; status: string }>;
};

export type SubscriptionEvent = { id: string; text: string; checkpoint?: string };
export type SubscriptionInboxEvent = {
  sequence: number;
  subscription_id: string;
  event_id: string;
  content: string;
  input: TurnInput;
  source_key: string;
  turn_id: string | null;
  turn_status: string | null;
  resolved: boolean;
};

export type SubscriptionsRepository = {
  list(ownerId?: number): Array<SubscriptionRecord>;
  get(id: string): SubscriptionRecord | null;
  create(record: SubscriptionRecord): SubscriptionRecord;
  replace(
    id: string,
    input: Pick<SubscriptionRecord, 'script_path' | 'artifact' | 'config' | 'enabled'>,
  ): SubscriptionRecord;
  fence(id: string, status: SubscriptionStatus, error?: string | null): SubscriptionRecord;
  state(id: string, generation: number, status: SubscriptionStatus, error?: string | null): void;
  delete(id: string): void;
  events(id: string): Array<SubscriptionInboxEvent>;
  accept(
    id: string,
    generation: number,
    event: SubscriptionEvent,
    input: TurnInput,
  ): SubscriptionInboxEvent;
  link(id: string, eventId: string, turnId: string, status: string): void;
  turnState(id: string, eventId: string, status: string): void;
};

export type SubscriptionRunnerStart = {
  artifact: string;
  config: JsonValue;
  checkpoint: string | null;
  onEvent(event: SubscriptionEvent): Promise<void>;
  onExit(error?: string): void;
};

export type SubscriptionWorker = { stop(): Promise<void> };

export type SubscriptionsOptions = {
  repository: SubscriptionsRepository;
  agents: { get(id: number): { archived_at: string | null } | null };
  sessions: {
    submit(ownerId: number, sourceKey: string, input: TurnInput): { id: string; status: string };
    getTurn(id: string): { status: string } | null;
  };
  artifacts: { snapshot(scriptPath: string): Promise<string> };
  runner: { start(input: SubscriptionRunnerStart): Promise<SubscriptionWorker> };
  onError?(error: Error): void;
};
