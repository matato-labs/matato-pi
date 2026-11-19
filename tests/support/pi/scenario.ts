import type {
  JsonObject,
  JsonValue,
  Model,
  PiEvent,
  RpcCommand,
  RpcData,
} from '../../../src/domain/sessions/types.ts';

export interface MockRequest {
  path: string;
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  json?: JsonValue;
  headers?: Record<string, string>;
}

export type PiWire = 'fragmented' | 'malformedJson';

export interface MockTurn {
  requests?: Array<MockRequest>;
  concurrentRequests?: Array<MockRequest>;
  tools?: Array<{ name: string; args: JsonObject }>;
  text?: string;
  events?: Array<PiEvent>;
  hold?: boolean;
  finishOnClose?: boolean;
  error?: string;
  exitCode?: number;
  wire?: PiWire;
  dropAcknowledgement?: true;
}

export interface MockResponse {
  success: boolean;
  data?: RpcData;
  error?: string;
}

export interface PiWorkerScenario {
  discoveryGate?: string;
  turns?: Array<MockTurn>;
  responses?: Partial<Record<RpcCommand['type'], MockResponse>>;
}

export interface PiScenario extends PiWorkerScenario {
  models?: Array<Model>;
  sessions?: Record<string, PiWorkerScenario>;
}

export type MockCommand = RpcCommand & { id: string };

export type MockLog =
  | { type: 'start'; pid: number; args: Array<string>; sessionId: string | null }
  | { type: 'command'; pid: number; command: MockCommand }
  | { type: 'tool'; pid: number; name: string; text: string }
  | {
      type: 'http';
      pid: number;
      path: string;
      method: NonNullable<MockRequest['method']>;
      status: number;
      body: JsonValue;
      cacheControl: string | null;
    };

export const mockModel: Model = { provider: 'mock', id: 'test', name: 'Mock Pi' };
