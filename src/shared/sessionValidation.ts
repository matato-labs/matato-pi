import { thinkingLevels as levels, type SnapshotEvent } from './apiTypes.ts';

type Json = null | boolean | number | string | Array<Json> | { [key: string]: Json };
type ObjectValue = { [key: string]: Json };
type Validator = (value: Json | undefined) => void;

function object(value: Json | undefined): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid live object');

  return value;
}

function requireValue(valid: boolean): void {
  if (!valid) throw new Error('Invalid live update');
}

const nonnegativeInteger: Validator = (value) =>
  requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
const text: Validator = (value) => requireValue(typeof value === 'string');
const boolean: Validator = (value) => requireValue(typeof value === 'boolean');
const nullableText: Validator = (value) =>
  requireValue(value === null || typeof value === 'string');
const nullableNumber: Validator = (value) =>
  requireValue(value === null || (typeof value === 'number' && Number.isFinite(value)));
const strings: Validator = (value) =>
  requireValue(Array.isArray(value) && value.every((item) => typeof item === 'string'));

function list(value: Json | undefined, validate: Validator): void {
  requireValue(Array.isArray(value));
  (value as Array<Json>).forEach(validate);
}

function optionalText(item: ObjectValue, keys: Array<string>): void {
  for (const key of keys) if (item[key] !== undefined) text(item[key]);
}

function named(value: Json | undefined): void {
  const item = object(value);
  text(item.name);
  optionalText(item, ['description', 'source']);
  if (item.sourceInfo !== undefined) optionalText(object(item.sourceInfo), ['path', 'scope']);
}

const thinkingLevel: Validator = (value) => requireValue(levels.some((level) => level === value));

function model(value: Json | undefined): void {
  const item = object(value);
  text(item.id);
  text(item.provider);
  optionalText(item, ['name']);
  if (item.thinking_levels !== undefined) list(item.thinking_levels, thinkingLevel);
}

function dialog(value: Json | undefined): void {
  if (value === null) return;
  const item = object(value);
  text(item.id);
  text(item.title);
  requireValue(['select', 'confirm', 'input', 'editor'].includes(item.method as string));
  optionalText(item, ['message', 'prefill', 'placeholder']);
  if (item.options !== undefined) strings(item.options);
}

function editor(value: Json | undefined): void {
  if (value === null) return;
  const item = object(value);
  text(item.id);
  text(item.text);
  if (item.hasImages !== undefined) boolean(item.hasImages);
}

function notice(value: Json | undefined): void {
  const item = object(value);
  text(item.message);
  optionalText(item, ['type']);
}

const tokenCount: Validator = (value) =>
  requireValue(typeof value === 'number' && Number.isFinite(value) && value >= 0);

function tokenUsage(value: Json | undefined): void {
  const item = object(value);

  for (const key of ['total_tokens', 'context_tokens']) tokenCount(item[key]);

  for (const key of ['context_limit', 'rotation_limit'])
    if (item[key] !== null) tokenCount(item[key]);
}

function queue(value: Json | undefined): void {
  const item = object(value);
  strings(item.steering);
  strings(item.followUp);
}

const statuses = [
  'starting',
  'settled',
  'working',
  'waiting_for_input',
  'retrying',
  'compacting',
  'stopped',
  'interrupted',
  'failed',
];
const fieldValidators: Record<string, Validator> = {
  ...Object.fromEntries(
    ['title', 'error', 'commands_error', 'session_file', 'session_id'].map((key) => [
      key,
      nullableText,
    ]),
  ),
  token_usage: tokenUsage,
  status: (value) => requireValue(statuses.includes(value as string)),
  interrupted: boolean,
  tool_running: boolean,
  thinking_level: (value) => {
    if (value !== null) thinkingLevel(value);
  },
  run_started_at: nullableNumber,
  last_run_duration: nullableNumber,
  queue,
  queued_turns: (value) =>
    list(value, (entry) => {
      const item = object(entry);
      text(item.id);
      text(item.message);
      if (item.hasImages !== undefined) boolean(item.hasImages);
    }),
  editor_text: editor,
  model: (value) => {
    if (value !== null) model(value);
  },
  dialog,
  notices: (value) => list(value, notice),
  commands: (value) => list(value, named),
  available_models: (value) => list(value, model),
  thinking_levels: (value) => list(value, thinkingLevel),
};

function fields(value: Json | undefined): void {
  for (const [key, entry] of Object.entries(object(value))) {
    requireValue(Object.hasOwn(fieldValidators, key));
    fieldValidators[key]!(entry);
  }
}

const blockValidators: Record<string, (item: ObjectValue) => void> = {
  text: (item) => text(item.text),
  thinking: (item) => text(item.thinking),
  image: (item) => {
    text(item.data);
    text(item.mimeType);
  },
  toolCall: (item) => {
    text(item.id);
    optionalText(item, ['name', 'arguments']);
  },
};

function block(value: Json | undefined): void {
  const item = object(value);
  text(item.type);
  const type = item.type as string;
  requireValue(Object.hasOwn(blockValidators, type));
  blockValidators[type]!(item);
}

function message(value: Json | undefined): void {
  const item = object(value);
  text(item.role);
  optionalText(item, ['summary', 'stopReason', 'errorMessage']);
  if (item.content === undefined || typeof item.content === 'string') return;

  list(item.content, block);
}

function tool(value: Json | undefined): void {
  const item = object(value);
  text(item.id);
  text(item.name);
  text(item.args);
  requireValue(['preparing', 'running', 'done'].includes(item.status as string));
  boolean(item.error);
  if (item.result === null) return;

  list(object(item.result).content, (value) => {
    const part = object(value);
    requireValue(part.type === 'text');
    text(part.text);
  });
}

function partial(value: Json | undefined, incremental: boolean): void {
  const item = object(value);
  if (item.reset !== undefined) boolean(item.reset);

  for (const [index, entry] of Object.entries(object(item.blocks))) {
    requireValue(/^\d+$/.test(index));
    const part = object(entry);
    requireValue(['text', 'thinking', 'tool_call'].includes(part.type as string));
    requireValue(
      typeof part.content === 'string' || (incremental && typeof part.delta === 'string'),
    );
    requireValue(!(part.content !== undefined && part.delta !== undefined));
  }
}

function metadata(value: Json | undefined): void {
  if (value === undefined) return;
  const item = object(value);
  text(item.id);
  text(item.status);
  nullableText(item.name);
  requireValue(typeof item.agent_id === 'number' && Number.isSafeInteger(item.agent_id));
  if (item.unread_turn_ids !== undefined) strings(item.unread_turn_ids);
}

function tools(value: Json | undefined, validate: Validator): void {
  for (const [id, entry] of Object.entries(object(value))) {
    requireValue(!['__proto__', 'constructor', 'prototype'].includes(id));
    validate(entry);
    const item = object(entry);
    if (item.id !== undefined) requireValue(item.id === id);
    if (item.value !== undefined) requireValue(object(item.value).id === id);
  }
}

function toolChange(value: Json | undefined): void {
  const item = object(value);
  requireValue(
    Object.keys(item).every((key) => ['value', 'argsDelta', 'resultDelta'].includes(key)),
  );
  if (item.value !== undefined) tool(item.value);
  if (item.argsDelta !== undefined) text(item.argsDelta);
  if (item.resultDelta !== undefined) text(item.resultDelta);
  requireValue(
    item.value === undefined || (item.argsDelta === undefined && item.resultDelta === undefined),
  );
}

function change(value: Json | undefined): void {
  const item = object(value);
  requireValue(
    Object.keys(item).every((key) =>
      ['fields', 'messages', 'partial', 'tools', 'toolOrder'].includes(key),
    ),
  );
  if (item.fields !== undefined) fields(item.fields);
  if (item.messages !== undefined) list(item.messages, message);
  if (item.partial !== undefined) partial(item.partial, true);
  if (item.toolOrder !== undefined) strings(item.toolOrder);
  if (item.tools !== undefined) tools(item.tools, toolChange);
}

function snapshot(value: Json | undefined): void {
  const { messages, partial: blocks, tools: toolViews, tool_order: order, ...rest } = object(value);
  fields(rest);
  requireValue(statuses.includes(rest.status as string));
  list(messages, message);
  if (blocks !== undefined) partial(blocks, false);
  if (toolViews !== undefined) tools(toolViews, tool);
  if (order !== undefined) strings(order);
}

function history(value: Json | undefined, view: Json | undefined): void {
  if (value === undefined) return;

  const item = object(value);

  for (const key of ['start', 'end', 'total'])
    requireValue(
      typeof item[key] === 'number' && Number.isSafeInteger(item[key]) && item[key] >= 0,
    );

  const { start, end, total } = item as { start: number; end: number; total: number };
  const messages = object(view).messages as Array<Json>;
  requireValue(start <= end && end <= total && end - start === messages.length);
}

function snapshotEvent(event: ObjectValue): void {
  snapshot(event.view);
  history(event.history, event.view);
  if (event.type === 'history') {
    requireValue(event.history !== undefined);
    nonnegativeInteger(event.request_id);
  }
}

function errorEvent(event: ObjectValue): void {
  requireValue(typeof event.error === 'string');
  if (event.request_id !== undefined) nonnegativeInteger(event.request_id);
}

/** Validate the live envelope and operation payload before applying typed changes. */
export function parseSessionEvent(text: string, id: string): SnapshotEvent | null {
  const event = object(JSON.parse(text) as Json);
  if (event.session_id !== undefined && event.session_id !== id) return null;

  nonnegativeInteger(event.sequence);
  metadata(event.metadata);

  if (event.type === 'snapshot' || event.type === 'history') snapshotEvent(event);
  else if (event.type === 'change') change(event.change);
  else if (event.type === 'error') errorEvent(event);
  else requireValue(event.type === 'resync');

  return event as SnapshotEvent;
}
