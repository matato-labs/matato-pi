import assert from 'node:assert/strict';
import test from 'node:test';

import { createBridge } from '../../../src/server/security.ts';
import { memoryTools } from './scoring.mjs';
import { sdkFixture } from './sdkFixture.mjs';
import { startFencedWorker } from './workerFence.mjs';

async function fencedFixture(bridge, sessionId) {
  const token = bridge.issue(sessionId, 1, 'startup');
  const authorization = `Bearer ${token}`;
  const fixture = await sdkFixture({
    batches: [[...memoryTools, 'memorySearch']],
    onFetch() { assert.equal(bridge.scope(authorization)?.generation, 'rotated'); },
  });
  let onEvent;
  const delegated = [];
  const observed = [];
  const delivered = [];
  const pi = { start(options) {
    onEvent = options.onEvent;
    return { setGeneration(next) { delegated.push(next); bridge.updateGeneration(sessionId, next); } };
  } };
  const worker = startFencedWorker({ session: { id: sessionId }, generation: 'startup', onEvent: event => delivered.push(event) }, pi, bridge, event => observed.push(event));
  fixture.session.subscribe(event => {
    if (event.type === 'agent_start') worker.setGeneration('rotated');
    onEvent(event);
  });
  return { ...fixture, token, authorization, worker, delegated, observed, delivered };
}

test('real SDK events revoke CURRENT rotated credential after third execution, not early blocked siblings', async () => {
  const bridge = createBridge();
  const fixture = await fencedFixture(bridge, 'session-one');
  try {
    await fixture.session.prompt('Exercise fence');
    assert.equal(fixture.httpActions(), 3);
    assert.deepEqual(fixture.delegated, ['rotated']);
    assert.equal(bridge.scope(fixture.authorization), undefined);
    assert.deepEqual(fixture.observed, fixture.delivered);
    assert.equal(fixture.observed.filter(event => event.type === 'tool_execution_end').length, 5);
    // Updating a deleted credential cannot restore it. A new worker must issue a fresh token.
    fixture.worker.setGeneration('another-turn');
    assert.equal(bridge.scope(fixture.authorization), undefined);
  } finally { await fixture.close(); }
});

test('next case uses a fresh worker/token; another bot remains independent after the fence', async () => {
  const bridge = createBridge();
  const first = await fencedFixture(bridge, 'same-session');
  const other = await fencedFixture(bridge, 'other-session');
  try {
    await first.session.prompt('First case');
    assert.equal(bridge.scope(first.authorization), undefined);
    assert.equal(bridge.scope(other.authorization)?.sessionId, 'other-session');
    await first.close();
    const next = await fencedFixture(bridge, 'same-session');
    try {
      assert.notEqual(next.token, first.token);
      assert.equal(bridge.scope(first.authorization), undefined);
      await next.session.prompt('Next case with fresh worker');
      await other.session.prompt('Independent bot');
      assert.equal(next.httpActions(), 3);
      assert.equal(other.httpActions(), 3);
      assert.equal(bridge.scope(next.authorization), undefined);
      assert.equal(bridge.scope(other.authorization), undefined);
    } finally { await next.close(); }
  } finally { await first.close(); await other.close(); }
});
