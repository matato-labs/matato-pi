import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, onTestFinished, test, vi } from 'vitest';

import type { SubscriptionRunnerStart } from '../src/domain/subscriptions/index.ts';
import * as subscriptionWorkers from '../src/subscriptions/index.ts';

import {
  registerFixtureSubscription,
  startSubscriptionApplication,
  subscriptionFixtureFiles,
  waitForSubscriptionProof,
  type SubscriptionApplication,
  type SubscriptionFixtureFiles,
} from './fixtures/subscriptionRuntime.ts';

const first = { sequence: 1, text: 'TEST DATA: first local feed item; no real AI.' };
const second = { sequence: 2, text: 'TEST DATA: checkpoint catchup item.' };

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'subscriptionRuntime-'));
  const files = subscriptionFixtureFiles(root);
  const applications: Array<SubscriptionApplication> = [];
  const callbacks: Array<SubscriptionRunnerStart> = [];
  const createRunner = subscriptionWorkers.createSubscriptionRunner;
  // Observe callbacks without replacing real process launch, IPC, ack, or termination.
  const runnerSpy = vi
    .spyOn(subscriptionWorkers, 'createSubscriptionRunner')
    .mockImplementation(() => {
      const runner = createRunner();
      return {
        start(input) {
          callbacks.push(input);
          return runner.start(input);
        },
      };
    });
  onTestFinished(async () => {
    for (const app of applications.toReversed()) await app.close();
    runnerSpy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  });
  const start = async () => {
    const app = await startSubscriptionApplication(files);
    applications.push(app);
    return app;
  };
  const app = await start();

  return { files, app, start, callbacks };
}

async function ack(files: SubscriptionFixtureFiles, checkpoint: string) {
  await expect
    .poll(() =>
      files.evidence().some((entry) => entry.type === 'ack' && entry.checkpoint === checkpoint),
    )
    .toBe(true);
}

function workerStopped(files: SubscriptionFixtureFiles, pid: number) {
  expect(files.evidence()).toContainEqual({ pid, type: 'stale-rejected' });
  expect(files.evidence()).toContainEqual({ pid, type: 'stop' });
  expect(files.evidence().filter((entry) => entry.type === 'stale-accepted')).toEqual([]);
  expect(() => process.kill(pid, 0)).toThrow();
}

function workerPid(files: SubscriptionFixtureFiles) {
  const started = files.evidence().findLast((entry) => entry.type === 'start');
  expect(started).toBeDefined();
  return started!.pid;
}

function assistantText(app: SubscriptionApplication, sessionId: string) {
  return JSON.stringify(
    app.services.sessions
      .snapshot(sessionId)
      .view.messages.filter((message) => message.role === 'assistant'),
  );
}

test('live bridge registration polls a local feed, durably acks, and completes in the existing bot conversation', async () => {
  const { app, files, callbacks } = await fixture();
  files.feed([first]);
  const { agent, session, subscription, headers } = await registerFixtureSubscription(app, files);
  const proof = await waitForSubscriptionProof(app, agent.id, subscription.id, 1);
  await ack(files, '1');

  expect(proof).toMatchObject({
    checkpoint: '1',
    status: 'running',
    backlog: { pending: 0, unresolved: 0, total: 1 },
  });
  expect(app.services.sessions.list({ agentId: agent.id }).map((item) => item.id)).toEqual([
    session.id,
  ]);
  const turn = app.services.sessions.getTurn(proof.linked_turns[0]!.turn_id);
  expect(turn).toMatchObject({
    session_id: session.id,
    source_kind: 'subscription',
    status: 'completed',
  });
  expect(assistantText(app, session.id)).toContain(first.text);
  expect(assistantText(app, session.id)).toContain('Fixture reply:');
  const snapshot = await fetch(`${app.url}/api/ui/sessions/${session.id}/snapshot`);
  expect(snapshot.status).toBe(200);
  expect(await snapshot.text()).toContain(first.text);
  const status = await fetch(`${app.url}/api/internal/subscriptions/${subscription.id}`, {
    headers,
  });
  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({
    subscription: { checkpoint: '1', linked_turns: [{ status: 'completed' }] },
  });

  const polls = files.evidence().filter((entry) => entry.type === 'poll').length;
  await expect
    .poll(() => files.evidence().filter((entry) => entry.type === 'poll').length)
    .toBeGreaterThan(polls + 2);
  expect(app.services.sessions.turns(session.id)).toHaveLength(1);
  const transcript = app.services.sessions.get(session.id)!.session_file!;
  expect(readFileSync(transcript, 'utf8')).toContain(first.text);
  const pid = workerPid(files);
  await app.close();
  workerStopped(files, pid);
  await expect(
    callbacks[0]!.onEvent({ id: 'after-shutdown', text: 'TEST DATA: rejected', checkpoint: '999' }),
  ).rejects.toThrow('stopped');
  expect(() => callbacks[0]!.onExit('late exit after database closure')).not.toThrow();
  await expect(fetch(app.url)).rejects.toThrow();
}, 20_000);

test('restart catches up from SQLite checkpoint using the pinned artifact and the same durable session', async () => {
  const { app, files, start } = await fixture();
  files.feed([first]);
  const { agent, session, subscription } = await registerFixtureSubscription(app, files);
  const before = await waitForSubscriptionProof(app, agent.id, subscription.id, 1);
  await ack(files, '1');
  const sessionFile = app.services.sessions.get(session.id)!.session_file;
  const pid = workerPid(files);
  await app.close();
  workerStopped(files, pid);

  // A restart must not read an edited source script or start again at feed item 1.
  writeFileSync(files.scriptPath, 'throw new Error("TEST DATA: edited source must not execute");');
  files.feed([first, second]);
  const restarted = await start();
  const after = await waitForSubscriptionProof(restarted, agent.id, subscription.id, 2);
  await ack(files, '2');
  expect(after.checkpoint).toBe('2');
  expect(after.artifact).toBe(before.artifact);
  expect(after.generation).toBeGreaterThan(before.generation);
  expect(after.linked_turns[0]).toEqual(before.linked_turns[0]);
  expect(
    files
      .evidence()
      .filter((entry) => entry.type === 'start')
      .map((entry) => entry.checkpoint),
  ).toEqual([null, '1']);
  expect(
    files
      .evidence()
      .filter((entry) => entry.type === 'ack')
      .map((entry) => entry.checkpoint),
  ).toEqual(['1', '2']);
  expect(restarted.services.sessions.get(session.id)!.session_file).toBe(sessionFile);
  expect(restarted.services.sessions.turns(session.id)).toHaveLength(2);
  expect(assistantText(restarted, session.id)).toContain(first.text);
  expect(assistantText(restarted, session.id)).toContain(second.text);
  const nextPid = workerPid(files);
  await restarted.close();
  workerStopped(files, nextPid);
}, 20_000);

test('restart reconciles a durable turn whose inbox linkage was lost without submitting a second turn', async () => {
  const { app, files, start } = await fixture();
  files.feed([first]);
  const { agent, session, subscription } = await registerFixtureSubscription(app, files);
  const before = await waitForSubscriptionProof(app, agent.id, subscription.id, 1);
  await ack(files, '1');
  const turnId = before.linked_turns[0]!.turn_id;
  const original = app.services.sessions.getTurn(turnId)!;

  // Model the crash window: the turn committed, but its inbox linkage did not.
  app.services.database.sqlite
    .prepare(
      'UPDATE subscription_events SET turn_id = NULL, turn_status = NULL, resolved = 0 WHERE subscription_id = ?',
    )
    .run(subscription.id);
  await app.close();
  const restarted = await start();
  const after = await waitForSubscriptionProof(restarted, agent.id, subscription.id, 1);

  expect(after.linked_turns[0]!.turn_id).toBe(turnId);
  expect(restarted.services.sessions.turns(session.id)).toHaveLength(1);
  expect(restarted.services.sessions.getTurn(turnId)!.input).toEqual(original.input);
  expect(after.checkpoint).toBe('1');
  expect(after.backlog.pending).toBe(0);
}, 20_000);

test('disable and delete stop real workers, reject late callbacks, and preserve completed turns', async () => {
  const { app, files, callbacks } = await fixture();
  files.feed([first]);
  const { agent, session, subscription, headers } = await registerFixtureSubscription(app, files);
  await waitForSubscriptionProof(app, agent.id, subscription.id, 1);
  await ack(files, '1');
  const pid = workerPid(files);
  const disabled = await fetch(`${app.url}/api/internal/subscriptions/${subscription.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ enabled: false }),
  });
  expect(disabled.status).toBe(200);
  workerStopped(files, pid);
  await expect(
    callbacks[0]!.onEvent({ id: 'after-disable', text: 'TEST DATA: rejected', checkpoint: '999' }),
  ).rejects.toThrow('stopped');
  files.feed([first, second]);
  expect(app.services.subscriptions.get(agent.id, subscription.id)).toMatchObject({
    enabled: false,
    status: 'disabled',
    checkpoint: '1',
  });
  expect(app.services.sessions.turns(session.id)).toHaveLength(1);

  const enabled = await fetch(`${app.url}/api/internal/subscriptions/${subscription.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ enabled: true }),
  });
  expect(enabled.status).toBe(200);
  await waitForSubscriptionProof(app, agent.id, subscription.id, 2);
  await ack(files, '2');
  const nextPid = workerPid(files);
  const deleted = await fetch(`${app.url}/api/internal/subscriptions/${subscription.id}`, {
    method: 'DELETE',
    headers: { authorization: headers.authorization, 'x-matato-pi-session': session.id },
  });
  expect(deleted.status).toBe(204);
  workerStopped(files, nextPid);
  await expect(
    callbacks[1]!.onEvent({ id: 'after-delete', text: 'TEST DATA: rejected', checkpoint: '999' }),
  ).rejects.toThrow('stopped');
  files.feed([
    first,
    second,
    { sequence: 3, text: 'TEST DATA: deleted worker must never deliver' },
  ]);
  expect(app.services.subscriptions.get(agent.id, subscription.id)).toBeNull();
  expect(app.services.sessions.turns(session.id)).toHaveLength(2);
  expect(assistantText(app, session.id)).toContain(second.text);
}, 20_000);

test('owner deletion stops the real polling worker and revokes the live subscription bridge', async () => {
  const { app, files, callbacks } = await fixture();
  files.feed([first]);
  const { agent, session, subscription, headers } = await registerFixtureSubscription(app, files);
  await waitForSubscriptionProof(app, agent.id, subscription.id, 1);
  await ack(files, '1');
  const pid = workerPid(files);
  const response = await fetch(`${app.url}/api/ui/agents/${agent.id}`, { method: 'DELETE' });
  expect(response.status).toBe(204);
  workerStopped(files, pid);
  await expect(
    callbacks[0]!.onEvent({
      id: 'after-owner-delete',
      text: 'TEST DATA: rejected',
      checkpoint: '999',
    }),
  ).rejects.toThrow('stopped');
  expect(app.services.agents.get(agent.id)).toBeNull();
  expect(app.services.sessions.get(session.id)).toBeNull();
  expect(
    (await fetch(`${app.url}/api/internal/subscriptions/${subscription.id}`, { headers })).status,
  ).toBe(401);
  expect(
    files
      .evidence()
      .filter((entry) => entry.type === 'ack')
      .map((entry) => entry.checkpoint),
  ).toEqual(['1']);
}, 20_000);
