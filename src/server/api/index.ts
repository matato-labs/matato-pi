import { Ajv } from 'ajv';
import websocket from '@fastify/websocket';
import type { FastifyInstance } from 'fastify';
import type { AgentsService } from '../../domain/agents/index.js';
import type { AutomationsService } from '../../domain/automations/index.js';
import type { BotMessages } from '../../domain/botMessages/index.js';
import type { Sessions } from '../../domain/sessions/index.js';
import type { SettingsService } from '../../domain/settings/index.js';
import type { Channels } from '../../channel/index.js';
import type { Bridge } from '../security.js';
import { registerErrors } from './errors.js';
import { registerAgents, registerAutomations, registerSettings } from './catalog.js';
import { registerSessions } from './sessions.js';
import { registerInternal } from './internal.js';
import { registerConnections } from './connections.js';
import { createSnapshots, registerEvents } from './events.js';

export interface Diagnostics {
  status: string;
  uptime_seconds: number;
  version?: string;
  memory?: { rss: number; heap_used: number; heap_total: number };
  sessions: { active: number; total: number };
  workers: Array<{ name: string; state: string; pending?: number; last_error?: string | null }>;
  logs: Array<{ timestamp: string; level: string; message: string }>;
  metrics?: Array<{ name: string; value: number; unit?: string }>;
  database?: { status: string; size_bytes?: number };
  telemetry?: { enabled: boolean; status?: string };
}
export interface ApiServices {
  agents: AgentsService;
  automations: AutomationsService;
  settings: SettingsService;
  sessions: Sessions;
  botMessages: BotMessages;
  channels: Channels;
  bridge: Bridge;
  diagnostics: { snapshot(): Diagnostics | Promise<Diagnostics>; reportError(error: Error): void };
}
export async function registerApi(app: FastifyInstance, services: ApiServices): Promise<void> {
  await app.register(websocket, { options: { maxPayload: 1024 } });
  await app.register(async (routes) => {
    // Internal tool payloads must not be silently coerced or have forged fields stripped.
    const validator = new Ajv({ coerceTypes: false, removeAdditional: false, allErrors: false });
    routes.setValidatorCompiler(({ schema }) => validator.compile(schema));
    registerErrors(routes, (error) => services.diagnostics.reportError(error));
    const snapshots = createSnapshots(services.sessions);
    registerAutomations(routes, services);
    registerAgents(routes, services);
    registerSettings(routes, services);
    registerSessions(routes, services, snapshots);
    registerConnections(routes, services);
    await registerInternal(routes, services);
    registerEvents(routes, services, snapshots);
  });
}
