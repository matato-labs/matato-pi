// Native SDK + production registrar regression. Model output and HTTP receipts are synthetic.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '../../../pi-package/node_modules/@earendil-works/pi-coding-agent/dist/index.js';
import { getModel } from '../../../pi-package/node_modules/@earendil-works/pi-ai/dist/compat.js';
import { createAssistantMessageEventStream } from '../../../pi-package/node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js';
import memoryExtension from '../../../pi-package/extensions/memory.ts';
import budgetExtension from './budgetExtension.ts';
import { memoryTools } from './scoring.mjs';

export const memory = {
  id: '7c207390-92ca-4cf6-932c-b1e0047b10d2', agent_id: 3,
  source_session_id: 'origin-session', scope: 'private', text: 'Prefer short status reports.',
  revision: 1, inserted_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
};

function scriptedStream(steps, requests, session) {
  let index = 0;
  return (model, context) => {
    requests.push({ ...context, activeTools: session.getActiveToolNames() });
    const step = steps[index++];
    const calls = typeof step === 'function' ? step(context) : (step ?? []);
    const content = calls.length
      ? calls.map((call, slot) => ({ type: 'toolCall', id: `batch-${index}-${slot}`, ...call }))
      : [{ type: 'text', text: 'Synthetic script complete' }];
    const message = {
      role: 'assistant', content, api: model.api, provider: model.provider, model: model.id,
      stopReason: calls.length ? 'toolUse' : 'stop', timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    const stream = createAssistantMessageEventStream();
    stream.push({ type: 'done', reason: message.stopReason, message });
    stream.end();
    return stream;
  };
}

export async function productionBudgetFixture(steps) {
  const root = await mkdtemp(join(tmpdir(), 'production-budget-'));
  const originalFetch = globalThis.fetch;
  const environment = { PORT: '4000', MATATO_PI_AGENT_ID: '3', MATATO_PI_SESSION_ID: 'fixture-session', MATATO_PI_BRIDGE_TOKEN: 'fixture-token' };
  const originalEnv = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  const httpActions = [];
  const events = [];
  const requests = [];
  let session;
  Object.assign(process.env, environment);
  globalThis.fetch = async (url, options) => {
    const action = { url: String(url), method: options.method, body: options.body };
    httpActions.push(action);
    if (options.method === 'GET') return Response.json({ memories: [memory], total: 1, matched: 1, fallback: false });
    if (options.method === 'DELETE') return Response.json({ id: memory.id, deleted: true, revision: memory.revision });
    throw new Error(`Unexpected synthetic HTTP action: ${options.method}`);
  };
  const close = async () => {
    session?.dispose();
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  };
  try {
    const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
    const resourceLoader = new DefaultResourceLoader({
      cwd: root, agentDir: root, settingsManager, noExtensions: true, noSkills: true,
      noPromptTemplates: true, noThemes: true, noContextFiles: true,
      // Match configuration.mjs: reserve budget before the production reference guard.
      extensionFactories: [budgetExtension, memoryExtension],
    });
    await resourceLoader.reload();
    const modelRuntime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: join(root, 'models.json') });
    await modelRuntime.setRuntimeApiKey('anthropic', 'deterministic-fixture-only');
    const created = await createAgentSession({
      cwd: root, agentDir: root, resourceLoader, settingsManager, modelRuntime, tools: memoryTools,
      model: getModel('anthropic', 'claude-sonnet-4-5'), thinkingLevel: 'off', sessionManager: SessionManager.inMemory(root),
    });
    session = created.session;
    if (created.extensionsResult.errors.length) throw new Error(JSON.stringify(created.extensionsResult.errors));
    session.agent.streamFunction = scriptedStream(steps, requests, session);
    session.subscribe(event => events.push(event));
    await session.bindExtensions({});
    return {
      session, events, requests, httpActions, close,
      script(next) { session.agent.streamFunction = scriptedStream(next, requests, session); },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
