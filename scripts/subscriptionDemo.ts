// TEST DATA only. Run: SUBSCRIPTION_DEMO_PORT=<unused-port> npx tsx scripts/subscriptionDemo.ts
// Default port 0 selects an unused loopback port. Build the UI first with npx vite build.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import {
  registerFixtureSubscription,
  startSubscriptionApplication,
  subscriptionFixtureFiles,
  waitForSubscriptionProof,
  type SubscriptionApplication,
} from '../tests/fixtures/subscriptionRuntime.ts';

const port = Number(process.env.SUBSCRIPTION_DEMO_PORT ?? 0);
if (!Number.isInteger(port) || port < 0 || port > 65_535 || port === 4000)
  throw new Error('SUBSCRIPTION_DEMO_PORT must be 0 or an unused local port other than 4000');
const uiDirectory = resolve('dist/ui');
if (!existsSync(join(uiDirectory, 'index.html'))) throw new Error('Run npx vite build first');

const root = mkdtempSync(join(tmpdir(), 'matatoSubscriptionDemo-'));
const stop = new AbortController();
const requestStop = () => stop.abort();
// tsx and a process-group owner can both forward the same shutdown signal.
process.on('SIGTERM', requestStop);
process.on('SIGINT', requestStop);
let app: SubscriptionApplication | undefined;

try {
  const files = subscriptionFixtureFiles(root);
  const first = {
    sequence: 1,
    text: 'TEST DATA: local feed item 1. No real AI or external service.',
  };
  const second = {
    sequence: 2,
    text: 'TEST DATA: checkpoint catchup item 2. Deterministic fixture response.',
  };
  files.feed([first]);
  app = await startSubscriptionApplication(files, { port, uiDirectory });
  stop.signal.throwIfAborted();
  const { agent, session, subscription } = await registerFixtureSubscription(app, files);
  await waitForSubscriptionProof(app, agent.id, subscription.id, 1);
  for (const enabled of [false, true]) {
    if (enabled) files.feed([first, second]);
    const response = await fetch(`${app.url}/api/internal/subscriptions/${subscription.id}`, {
      method: 'PATCH',
      headers: app.bridgeHeaders(session.id),
      body: JSON.stringify({ enabled }),
    });
    if (!response.ok)
      throw new Error(`Subscription update: ${response.status} ${await response.text()}`);
  }
  const proof = await waitForSubscriptionProof(app, agent.id, subscription.id, 2);
  const deadline = Date.now() + 5000;
  while (!files.evidence().some((entry) => entry.type === 'ack' && entry.checkpoint === '2')) {
    if (Date.now() > deadline) throw new Error('Worker did not receive checkpoint 2 ack');
    await setTimeout(25, undefined, { signal: stop.signal });
  }
  console.log(
    JSON.stringify(
      {
        label: 'TEST DATA — deterministic Pi fixture, no real AI, no external network',
        url: app.url,
        conversationUrl: `${app.url}/sessions/${session.id}`,
        dataPath: root,
        botId: agent.id,
        sessionId: session.id,
        subscriptionId: subscription.id,
        checkpoint: proof.checkpoint,
        completedTurns: proof.linked_turns,
        ackEvidencePath: files.config.logPath,
        registration: 'Live bridge HTTP API with the real Pi credential lifecycle',
      },
      null,
      2,
    ),
  );
  console.log('TEST DATA demo ready. Retained until SIGTERM or SIGINT.');
  if (!stop.signal.aborted)
    await new Promise<void>((done) =>
      stop.signal.addEventListener('abort', () => done(), { once: true }),
    );
} finally {
  // Never remove storage until the application confirms that its workers have stopped.
  await app?.close();
  rmSync(root, { recursive: true, force: true });
  process.off('SIGTERM', requestStop);
  process.off('SIGINT', requestStop);
  console.log(`TEST DATA cleanup confirmed: application closed; removed ${root}`);
}
