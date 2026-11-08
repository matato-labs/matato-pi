import type { Message, RpcResponse, TurnInput } from './types.ts';

export type TurnStatus =
  | 'queued'
  | 'dispatching'
  | 'running'
  | 'waiting'
  | 'uncertain'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type Turn = {
  id: string;
  session_id: string;
  source_key: string;
  source_kind: string;
  input: TurnInput;
  status: TurnStatus;
  result: Message | null;
  response: RpcResponse | null;
  error: string | null;
  started_at: string | null;
  inserted_at: string;
  updated_at: string;
};

export type TurnPatch = Partial<
  Pick<Turn, 'status' | 'result' | 'response' | 'error' | 'started_at'>
>;
