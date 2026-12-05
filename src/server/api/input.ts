import { Ajv, type ValidateFunction } from 'ajv';
import { parse as parseQuery } from 'node:querystring';
import type { MiddlewareHandler } from 'hono';
import { readBody } from '../requestBody.ts';
import { httpOnly } from '../webSocketTransport.ts';

import type { JsonValue } from '../../domain/sessions/index.ts';
import type { HttpContext, ServerEnv } from '../httpLifecycle.ts';
import type { Schema } from './schema.ts';
import { invalid } from './validation.ts';

const ajv = new Ajv({ coerceTypes: false, removeAdditional: false, allErrors: false });

// Registration can run again in the same process when a desktop workspace restarts.
// Cache by schema content, not the identity of each registration's object literals.
const compiled = new Map<string, ValidateFunction>();

function compile(schema?: Schema) {
  if (!schema) return;
  const key = JSON.stringify(schema);
  const existing = compiled.get(key);
  if (existing) return existing;
  const check = ajv.compile(schema);
  compiled.set(key, check);
  return check;
}

type InputSchema = { params?: Schema; query?: Schema; body?: Schema };
type InputOptions = {
  limit?: number;
  defaultEmpty?: boolean;
  websocket?: boolean;
  beforeValidate?: (c: HttpContext) => void;
};

function validateQuery(c: HttpContext, check?: ValidateFunction) {
  if (!check) return;
  // Retain repeated keys as arrays for strict schema validation.
  const values = parseQuery(new URL(c.req.url).search.slice(1), '&', '=', { maxKeys: 0 });
  if (!check(values)) return invalid(check.errors!, c);
  c.req.addValidatedData('query', values);
}

function validateBody(c: HttpContext, payload: JsonValue | undefined, check?: ValidateFunction) {
  if (!check) return;
  if (!check(payload)) return invalid(check.errors!, c);
  if (payload != null) c.req.addValidatedData('json', payload);
}

/** Compile once at registration. Admit only the original, uncoerced values. */
export function validate<Body = never, Query = never>(
  schema: InputSchema = {},
  options: InputOptions = {},
): MiddlewareHandler<ServerEnv, string, { out: { json: Body; query: Query } }> {
  const params = compile(schema.params);
  const body = compile(schema.body);
  const query = compile(schema.query);
  return async (c, next) => {
    let payload = await readBody(c, options.limit);
    if (payload === undefined && options.defaultEmpty) payload = {};
    if (c.var.isClosing()) return c.json({ error: 'Application is closing' }, 503);
    options.beforeValidate?.(c);
    if (params && !params(c.req.param())) return invalid(params.errors!, c);
    const failure = validateBody(c, payload, body) ?? validateQuery(c, query);
    if (failure) return failure;
    if (!options.websocket) return httpOnly(c, next);
    await next();
  };
}

export function guard(check: (c: HttpContext) => void): MiddlewareHandler<ServerEnv> {
  return async (c, next) => {
    check(c);
    await next();
  };
}

export const noStore = guard((c) => c.header('Cache-Control', 'no-store'));
