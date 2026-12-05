import type { HttpApp } from '../httpLifecycle.ts';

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
 * @param app - Hono application.
 * @param services - Application services shared by route handlers.
 */
export function registerApi(app: HttpApp, services: ApiServices): void {
  registerErrors(app, (error) => services.diagnostics.reportError(error));

  const snapshots = createSnapshots(services.sessions);

  registerAutomations(app, services);
  registerWebhooks(app, services);
  registerAgents(app, services);
  registerSettings(app, services);
  registerSessions(app, services, snapshots);
  registerConnections(app, services);
  registerInternal(app, services);
  registerEvents(app, services, snapshots);
  registerCompletions(app, services.subscribeCompletions);
  registerBrowser(app, services);
  registerBrowserTools(app, services);
}
