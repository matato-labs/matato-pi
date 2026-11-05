// Deterministic SDK fixture, not model acceptance. No model or application service starts.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '../../../pi-package/node_modules/@earendil-works/pi-coding-agent/dist/index.js';
import { getModel } from '../../../pi-package/node_modules/@earendil-works/pi-ai/dist/compat.js';
import { createAssistantMessageEventStream } from '../../../pi-package/node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js';
import budgetExtension from './budgetExtension.ts';
import { memoryTools } from './scoring.mjs';

function scriptedStream(batches, requests) {
  let index = 0;
  return (model, context) => {
    requests.push(context);
    const names = batches[index++] ?? [];
    const content = names.length ? names.map((name, call) => ({ type: 'toolCall', id: `batch-${index}-${call}`, name, arguments: {} })) : [{ type: 'text', text: 'Fixture complete' }];
    const message = {
      role: 'assistant', content, api: model.api, provider: model.provider, model: model.id,
      stopReason: names.length ? 'toolUse' : 'stop', timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    const stream = createAssistantMessageEventStream();
    stream.push({ type: 'done', reason: message.stopReason, message });
    stream.end();
    return stream;
  };
}

export async function sdkFixture({ batches, executionMode, fail = false, onFetch = () => {} }) {
  const root = await mkdtemp(join(tmpdir(), 'productionTrial-sdk-'));
  const events = [];
  const executed = [];
  const requests = [];
  let httpActions = 0;
  const fixtureFetch = async () => {
    httpActions += 1;
    await onFetch();
    if (fail) throw new Error('Fixture HTTP failure');
    return { content: [{ type: 'text', text: 'Mocked HTTP response' }], details: {} };
  };
  const registerTools = pi => {
    for (const name of [...memoryTools, 'fixtureOther']) pi.registerTool({
      name, label: name, description: 'Deterministic fixture only', parameters: { type: 'object', properties: {} }, executionMode,
      async execute() {
        executed.push(name);
        if (memoryTools.includes(name)) return fixtureFetch();
        return { content: [{ type: 'text', text: 'Nonmemory fixture result' }], details: {} };
      },
    });
    pi.on('tool_call', event => { events.push({ type: 'fixture_preflight', toolName: event.toolName, httpActions }); });
  };
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({
    cwd: root, agentDir: root, settingsManager, noExtensions: true, noSkills: true,
    noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: [registerTools, budgetExtension],
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: join(root, 'models.json') });
  await modelRuntime.setRuntimeApiKey('anthropic', 'deterministic-fixture-only');
  const { session, extensionsResult } = await createAgentSession({
    cwd: root, agentDir: root, resourceLoader, settingsManager, modelRuntime, tools: [...memoryTools, 'fixtureOther'],
    model: getModel('anthropic', 'claude-sonnet-4-5'), thinkingLevel: 'off', sessionManager: SessionManager.inMemory(root),
  });
  if (extensionsResult.errors.length) throw new Error(JSON.stringify(extensionsResult.errors));
  session.agent.streamFunction = scriptedStream(batches, requests);
  session.subscribe(event => events.push(event));
  await session.bindExtensions({});
  return {
    session, events, executed, requests, httpActions: () => httpActions,
    script(next) { session.agent.streamFunction = scriptedStream(next, requests); },
    async close() { session.dispose(); await rm(root, { recursive: true, force: true }); },
  };
}
