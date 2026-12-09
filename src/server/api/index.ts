import type { HttpApp } from '../httpLifecycle.ts';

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

  registerAutomations(app, services);
  registerWebhooks(app, services);
  registerAgents(app, services);
  registerSettings(app, services);
  registerSessions(app, services, snapshots);
  registerConnections(app, services);
  registerInternal(app, services);
  registerEvents(app, services, snapshots);
  registerCompletions(app, services.subscribeCompletions);
  registerSpeech(app, services.speech);
  registerBrowser(app, services);
  registerBrowserTools(app, services);
}
