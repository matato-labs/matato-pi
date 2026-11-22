import { Ajv } from 'ajv';
import websocket from '@fastify/websocket';
import type { FastifyInstance } from 'fastify';

import type { BrowserService } from '../../domain/browser/index.ts';
import { registerBrowser } from './browser.ts';
import { registerBrowserTools } from './browserTools.ts';

import type { WebhooksService } from '../../domain/webhooks/index.ts';
import { registerWebhooks } from './webhooks.ts';

import type { AgentsService } from '../../domain/agents/index.ts';
import type { AutomationsService } from '../../domain/automations/index.ts';
import type { BotMessages } from '../../domain/botMessages/index.ts';
import type { Sessions } from '../../domain/sessions/index.ts';
import type { SettingsService } from '../../domain/settings/index.ts';
import type { Channels } from '../../channel/index.ts';
import type { Bridge } from '../security.ts';

import { registerErrors } from './errors.ts';
import { registerAgents, registerAutomations, registerSettings } from './catalog.ts';
import { registerSessions } from './sessions.ts';
import { registerInternal } from './internal.ts';
import { registerConnections } from './connections.ts';
import { createSnapshots, registerEvents } from './events.ts';
import { registerCompletions } from './completions.ts';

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
  workspace: string;
  subscribeCompletions(notify: (turnId: string) => void): () => void;
  agents: AgentsService;
  /** Mark a bot deleted after shutdown, retaining its records and files. */
  deleteAgent(id: number): Promise<void>;
  automations: AutomationsService;
  webhooks: WebhooksService;
  settings: SettingsService;
  sessions: Sessions;
  botMessages: BotMessages;
  channels: Channels;
  browser: BrowserService;
  browserOrigin?: string;
  bridge: Bridge;
  diagnostics: {
    /**
     * Collect the current application diagnostics for the API response.
     * @returns Diagnostics immediately or through a promise.
     */
    snapshot(): Diagnostics | Promise<Diagnostics>;

    /**
     * Report an API failure through application diagnostics.
     * @param error - Failure to record; not sent directly to clients.
     * @returns Nothing; records the failure through the configured reporter.
     */
    reportError(error: Error): void;
  };
}

/**
 * Register API routes, strict schema validation, error mapping, and WebSocket support.
 * @param app - Fastify instance that receives an encapsulated API scope.
 * @param services - Application services shared by route handlers.
 * @returns A promise that resolves after route registration is requested.
 * @throws {Error} If plugin or route registration fails.
 */
export async function registerApi(app: FastifyInstance, services: ApiServices): Promise<void> {
  // This plugin version has no route wsOptions. Bound the transport globally,
  // then retain the smaller transcript budget on its existing connection.
  await app.register(websocket, { options: { maxPayload: 16_384 } });
  app.websocketServer.on('connection', (socket, request) => {
    if (request.url?.split('?')[0] !== '/api/ui/events') return;
    socket.prependListener('message', (data) => {
      if (!(data instanceof Buffer) || data.length > 1024) socket.close(1009);
    });
  });

  await app.register(async (routes) => {
    // Internal tool payloads must not be silently coerced or have forged fields stripped.
    const validator = new Ajv({ coerceTypes: false, removeAdditional: false, allErrors: false });

    routes.setValidatorCompiler(({ schema }) => validator.compile(schema));
    registerErrors(routes, (error) => services.diagnostics.reportError(error));

    const snapshots = createSnapshots(services.sessions);

    registerAutomations(routes, services);
    registerWebhooks(routes, services);
    registerAgents(routes, services);
    registerSettings(routes, services);
    registerSessions(routes, services, snapshots);
    registerConnections(routes, services);
    await registerInternal(routes, services);
    registerEvents(routes, services, snapshots);
    registerCompletions(routes, services.subscribeCompletions);
    registerBrowser(routes, services);
    registerBrowserTools(routes, services);
  });
}
