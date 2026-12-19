import { Hono } from 'hono';

import type { HttpApp, ServerEnv } from '../httpLifecycle.ts';
import { registerMcp } from '../mcp/index.ts';

import { registerBrowser } from './browser.ts';
import { registerBrowserTools } from './browserTools.ts';

import { registerWebhooks } from './webhooks.ts';

import { registerErrors } from './errors.ts';
import { registerAgents, registerAutomations, registerSettings } from './catalog.ts';
import { registerSessions } from './sessions.ts';
import { registerInternal } from './internal.ts';
import { registerConnections } from './connections.ts';
import { createSnapshots, registerEvents } from './events.ts';
import { registerCompletions } from './completions.ts';
import { registerDecisions } from './decisions.ts';
import { registerSpeech } from './speech.ts';
import type { ApiServices } from './services.ts';

export type { ApiServices, Diagnostics } from './services.ts';

/**
 * Register API routes, strict schema validation, error mapping, and WebSocket support.
 * @param app - Hono application.
 * @param services - Application services shared by route handlers.
 */
export function registerApi(app: HttpApp, services: ApiServices): void {
  registerErrors(app, (error) => services.diagnostics.reportError(error));

  const snapshots = createSnapshots(services.sessions);

  const actions = new Hono<ServerEnv>();
  registerErrors(actions, (error) => services.diagnostics.reportError(error));
  registerAutomations(actions, services);
  registerInternal(actions, services);
  registerDecisions(actions, services.decisions);
  registerBrowserTools(actions, services);
  app.route('/', actions);
  registerMcp(app, services, actions);

  registerWebhooks(app, services);
  registerAgents(app, services);
  registerSettings(app, services);
  registerSessions(app, services, snapshots);
  registerConnections(app, services);
  registerEvents(app, services, snapshots);
  registerCompletions(app, services.subscribeCompletions);
  registerSpeech(app, services.speech);
  registerBrowser(app, services);
}
