import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { createPi } from '../../src/pi/index.ts';
import { startApplication } from '../../src/server/bootstrap.ts';
import type { Subscription } from '../../src/domain/subscriptions/index.ts';
import { createSecretStoreFixture } from '../secretStoreFixture.ts';

export type FeedItem = { sequence: number; text: string };
export type WorkerEvidence = {
  pid: number;
  type: 'start' | 'ack' | 'poll' | 'stop' | 'stale-accepted' | 'stale-rejected';
  checkpoint?: string | null;
};

export function subscriptionFixtureFiles(root: string) {
  const workspace = join(root, 'workspace');
  const ui = join(root, 'testUi');
  const scriptPath = join(workspace, 'subscriptionPoll.mjs');
  const feedPath = join(root, 'TEST_DATA_feed.json');
  const logPath = join(root, 'TEST_DATA_worker.jsonl');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<h1>TEST DATA runtime fixture</h1>');
  copyFileSync(resolve('tests/fixtures/subscriptionPoll.mjs'), scriptPath);
  writeFileSync(logPath, '');
  writeFileSync(feedPath, '[]');

  return {
    root,
    ui,
    scriptPath,
    config: { feedPath, logPath },
    feed(items: Array<FeedItem>) {
      writeFileSync(`${feedPath}.next`, JSON.stringify(items));
      renameSync(`${feedPath}.next`, feedPath);
    },
    evidence: (): Array<WorkerEvidence> =>
      readFileSync(logPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as WorkerEvidence),
  };
}

export type SubscriptionFixtureFiles = ReturnType<typeof subscriptionFixtureFiles>;

export async function startSubscriptionApplication(
  files: SubscriptionFixtureFiles,
  options: { port?: number; uiDirectory?: string } = {},
) {
  let application: Awaited<ReturnType<typeof startApplication>>;
  const tokens = new Map<string, string>();
  const app = await startApplication({
    dataDirectory: files.root,
    sessionDirectory: join(files.root, 'sessions'),
    uiDirectory: options.uiDirectory ?? files.ui,
    port: options.port ?? 0,
    telemetryEndpoint: '',
    startWorkers: false,
    secretStore: createSecretStoreFixture(),
    pi: createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/fixtures/piRpc.mjs')],
      workingDirectory: join(files.root, 'workspace'),
      environment: {},
      baseUrl: () => application.url,
      bridge: {
        issue(sessionId, agentId, generation) {
          const token = application.services.bridge.issue(sessionId, agentId, generation);
          tokens.set(sessionId, token);
          return token;
        },
        revoke: (sessionId, generation) =>
          application.services.bridge.revoke(sessionId, generation),
        updateGeneration: (sessionId, generation) =>
          application.services.bridge.updateGeneration(sessionId, generation),
      },
    }),
  });
  application = app;
  try {
    await app.services.start(new AbortController().signal);
  } catch (error) {
    await app.close();
    throw error;
  }
  return {
    ...app,
    bridgeHeaders(sessionId: string) {
      const token = tokens.get(sessionId);
      if (!token) throw new Error('Fixture Pi has no live bridge credential');
      return {
        authorization: `Bearer ${token}`,
        'x-matato-pi-session': sessionId,
        'content-type': 'application/json',
      };
    },
  };
}

export type SubscriptionApplication = Awaited<ReturnType<typeof startSubscriptionApplication>>;

export async function registerFixtureSubscription(
  app: SubscriptionApplication,
  files: SubscriptionFixtureFiles,
) {
  const agent = app.services.agents.create({
    name: 'TEST DATA subscription bot',
    model: 'test/fixture',
  });
  const session = await app.services.sessions.createForAgent(agent.id);
  const headers = app.bridgeHeaders(session.id);
  const response = await fetch(`${app.url}/api/internal/subscriptions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ scriptPath: files.scriptPath, config: files.config }),
  });
  if (response.status !== 201)
    throw new Error(`Subscription registration: ${response.status} ${await response.text()}`);
  const { subscription } = (await response.json()) as { subscription: Subscription };

  return { agent, session, subscription, headers };
}

export async function waitForSubscriptionProof(
  app: SubscriptionApplication,
  ownerId: number,
  id: string,
  count: number,
) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const record = app.services.subscriptions.get(ownerId, id);
    if (
      record?.linked_turns.length === count &&
      record.linked_turns.every((turn) => turn.status === 'completed')
    )
      return record;
    await setTimeout(25);
  }
  throw new Error(
    `TEST DATA subscription did not complete ${count} turns: ${JSON.stringify(app.services.subscriptions.get(ownerId, id))}`,
  );
}
