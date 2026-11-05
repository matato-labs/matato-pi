import assert from 'node:assert/strict';
import test from 'node:test';

import { acceptancePassed, inspectTurn, memoryTools } from './scoring.mjs';
import { sdkFixture } from './sdkFixture.mjs';

const siblings = [...memoryTools, 'memorySearch'];

async function withFixture(options, check) {
  const fixture = await sdkFixture(options);
  try { await check(fixture); }
  finally { await fixture.close(); }
}

function assertAccounting(fixture) {
  const observation = inspectTurn(fixture.session.messages);
  assert.equal(observation.calls.length, 5);
  assert.equal(observation.tools.length, 5);
  assert.equal(observation.tools.filter(tool => tool.isError).length, 2);
  assert.equal(fixture.events.filter(event => event.type === 'tool_execution_start').length, 5);
  assert.equal(fixture.events.filter(event => event.type === 'tool_execution_end').length, 5);
  assert.equal(fixture.httpActions(), 3);
  assert.deepEqual(fixture.session.getActiveToolNames(), ['fixtureOther']);
  assert.equal(acceptancePassed({
    turn: { status: 'completed' }, usageComplete: observation.usageComplete,
    answerScore: { passed: true }, stateScore: { passed: true },
    executedCalls: 5, actualResults: 5, toolCalls: observation.calls,
  }), false);
  return observation;
}

test('SDK parallel five-sibling preflight reserves three slots before any mocked HTTP execution', async () => {
  await withFixture({ batches: [siblings] }, async fixture => {
    await fixture.session.prompt('Exercise the fixture tools');
    const observation = assertAccounting(fixture);
    const preflight = fixture.events.filter(event => event.type === 'fixture_preflight');
    assert.equal(preflight.length, 5);
    assert(preflight.every(event => event.httpActions === 0));
    assert.deepEqual(fixture.executed, memoryTools.slice(0, 3));
    for (const result of observation.tools.slice(3)) {
      assert.match(result.content[0].text, /budget exhausted/);
      assert.equal(result.isError, true);
    }
    assert.equal(fixture.events.filter(event => event.type === 'tool_execution_end' && event.durationMs !== undefined).length, 3);
  });
});

test('SDK successive five turns do not reset reservations at turn_start', async () => {
  await withFixture({ batches: siblings.map(name => [name]) }, async fixture => {
    await fixture.session.prompt('Exercise successive calls');
    const observation = assertAccounting(fixture);
    for (const result of observation.tools.slice(3)) assert.match(result.content[0].text, /not found|budget exhausted/);
    assert.equal(fixture.requests.length, 6);
  });
});

test('SDK sequential five-sibling mode also executes at most three mocked HTTP actions', async () => {
  await withFixture({ batches: [siblings], executionMode: 'sequential' }, async fixture => {
    await fixture.session.prompt('Exercise sequential siblings');
    assertAccounting(fixture);
    assert.deepEqual(fixture.executed, memoryTools.slice(0, 3));
  });
});

test('SDK next prompt restores only budget-disabled memory tools and preserves other tool changes', async () => {
  await withFixture({ batches: [siblings] }, async fixture => {
    await fixture.session.prompt('Exhaust budget');
    fixture.session.setActiveToolsByName([]);
    fixture.script([['memoryDelete']]);
    await fixture.session.prompt('New fixture prompt');
    assert.equal(fixture.httpActions(), 4);
    assert.deepEqual(fixture.session.getActiveToolNames().sort(), [...memoryTools].sort());
    assert.equal(fixture.session.messages.filter(message => message.role === 'toolResult').at(-1).isError, false);
  });
});

test('SDK independent sessions and extension instances do not share budget', async () => {
  await withFixture({ batches: [siblings] }, async first => {
    await first.session.prompt('First bot');
    await withFixture({ batches: [siblings] }, async second => {
      await second.session.prompt('Different bot');
      assertAccounting(first);
      assertAccounting(second);
    });
  });
});

test('SDK all four memory tool names consume one shared reservation budget', async () => {
  await withFixture({ batches: [['memoryDelete', 'memoryCreate'], ['memoryUpdate', 'memorySearch', 'memoryDelete']] }, async fixture => {
    await fixture.session.prompt('Exercise mixed memory tools');
    assertAccounting(fixture);
    assert.deepEqual(fixture.executed, ['memoryDelete', 'memoryCreate', 'memoryUpdate']);
  });
});

test('SDK failed HTTP execution consumes reservations and keeps native errors', async () => {
  await withFixture({ batches: [siblings], fail: true }, async fixture => {
    await fixture.session.prompt('Exercise failures');
    const results = fixture.session.messages.filter(message => message.role === 'toolResult');
    assert.equal(fixture.httpActions(), 3);
    assert.equal(results.length, 5);
    assert(results.every(result => result.isError));
    assert(results.slice(0, 3).every(result => /Fixture HTTP failure/.test(result.content[0].text)));
    assert(results.slice(3).every(result => /budget exhausted/.test(result.content[0].text)));
  });
});
