import type { JsonObject, JsonValue, PiEvent, RpcResponse } from '../domain/sessions/index.js';

const simpleEvents = new Set([
  'agent_start',
  'agent_end',
  'agent_settled',
  'turn_start',
  'turn_end',
  'compaction_start',
  'compaction_end',
  'auto_retry_start',
  'auto_retry_end',
  'summarization_retry_scheduled',
  'summarization_retry_attempt_start',
  'summarization_retry_finished',
  'session_info_changed',
]);

function object(value: JsonValue | undefined): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Pi emitted an invalid protocol object');
  return value;
}

function text(value: JsonValue | undefined): void {
  if (typeof value !== 'string') throw new Error('Pi emitted an invalid protocol object');
}

function response(value: JsonObject): RpcResponse {
  if (typeof value.success !== 'boolean') throw new Error('Pi emitted an invalid response');
  if (value.id !== undefined) text(value.id);
  if (value.data !== undefined && value.data !== null) object(value.data);
  return value as RpcResponse;
}

function queue(value: JsonObject): void {
  for (const field of ['steering', 'followUp']) {
    const list = value[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || !list.every((item) => typeof item === 'string'))
      throw new Error('Pi emitted an invalid queue');
  }
}

const message = (value: JsonObject) => text(object(value.message).role);

const tool = (value: JsonObject) => text(value.toolCallId);

const validators: Record<string, (value: JsonObject) => void> = {
  message_start: message,
  message_end: message,
  message_update: (value) => text(object(value.assistantMessageEvent).type),
  tool_execution_start: tool,
  tool_execution_update: tool,
  tool_execution_end: tool,
  extension_ui_request: (value) => {
    text(value.id);
    text(value.method);
  },
  extension_error: (value) => text(value.error),
  thinking_level_changed: (value) => text(value.level),
  entry_appended: (value) => {
    object(value.entry);
  },
  queue_update: queue,
};

function decode(line: string): JsonObject {
  let value: JsonValue;
  try {
    value = JSON.parse(line) as JsonValue;
  } catch {
    throw new Error('Pi emitted malformed JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Pi emitted a non-object protocol record');
  text(value.type);
  return value;
}
/**
 * Validate an untrusted wire envelope before it enters typed domain ports.
 * @param line - One JSON protocol record without its line delimiter.
 * @returns A validated event or response, or null for an unsupported event type.
 * @throws If JSON, the envelope, or a supported event payload is invalid.
 */
export function parseRecord(line: string): PiEvent | RpcResponse | null {
  const value = decode(line);
  const type = value.type as string;
  if (type === 'response') return response(value);
  if (simpleEvents.has(type)) return value as PiEvent;
  const validate = validators[type];
  if (!validate) return null;
  validate(value);
  return value as PiEvent;
}
