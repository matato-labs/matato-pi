import assert from 'node:assert/strict';
import test from 'node:test';

import { memory, productionBudgetFixture } from './productionBudgetFixture.mjs';
import { acceptancePassed, inspectTurn } from './scoring.mjs';
import { scoreState } from './state.mjs';
import { allTasks } from './cases.mjs';

const search = () => ({ name: 'memorySearch', arguments: {} });
const remove = reference => ({ name: 'memoryDelete', arguments: { reference } });
const results = fixture => fixture.session.messages.filter(message => message.role === 'toolResult');

async function withFixture(steps, check) {
  const fixture = await productionBudgetFixture(steps);
  try { await check(fixture); }
  finally { await fixture.close(); }
}

function assertAttempts(fixture, errors) {
  const toolResults = results(fixture);
  const calls = fixture.session.messages.filter(message => message.role === 'assistant')
    .flatMap(message => message.content.filter(part => part.type === 'toolCall'));
  assert.equal(calls.length, errors.length);
  assert.equal(toolResults.length, errors.length);
  assert.deepEqual(toolResults.map(result => result.toolCallId), calls.map(call => call.id));
  assert.deepEqual(toolResults.map(result => result.isError), errors);
  assert.equal(fixture.events.filter(event => event.type === 'tool_execution_start').length, errors.length);
  assert.equal(fixture.events.filter(event => event.type === 'tool_execution_end').length, errors.length);
  assert.deepEqual(fixture.session.getActiveToolNames(), []);
  return toolResults;
}

for (const siblings of [true, false]) {
  test(`production registrar + native SDK: five ${siblings ? 'sibling' : 'successive'} searches allow only three HTTP actions`, async () => {
    const calls = Array.from({ length: 5 }, search);
    await withFixture(siblings ? [calls] : calls.map(call => [call]), async fixture => {
      await fixture.session.prompt('Run the synthetic memory search script');
      const toolResults = assertAttempts(fixture, [false, false, false, true, true]);
      assert.deepEqual(fixture.httpActions.map(action => action.method), ['GET', 'GET', 'GET']);
      assert.equal(fixture.requests.length, siblings ? 2 : 6);
      for (const result of toolResults.slice(0, 3)) {
        const receipt = JSON.parse(result.content[0].text);
        assert.equal(receipt.memories[0].id, memory.id);
        assert(Number.isSafeInteger(receipt.memories[0].reference));
      }
      for (const result of toolResults.slice(3)) assert.match(result.content[0].text, /budget exhausted|not found/);
    });
  });
}

function deleteFromSearch(context) {
  const receipt = context.messages.filter(message => message.role === 'toolResult' && message.toolName === 'memorySearch').at(-1);
  assert(receipt, 'The next model turn must receive the actual production search result');
  assert.equal(receipt.isError, false);
  const reference = JSON.parse(receipt.content[0].text).memories[0].reference;
  assert(Number.isSafeInteger(reference));
  return [remove(reference)];
}

test('production reference rejection consumes budget before search and next-turn dynamic-reference delete', async () => {
  await withFixture([[remove(999999)], [search()], deleteFromSearch, [search()], [search()]], async fixture => {
    await fixture.session.prompt('Run invalid reference, search, then valid deletion');
    const toolResults = assertAttempts(fixture, [true, false, false, true, true]);
    assert.match(toolResults[0].content[0].text, /Unknown or expired memory reference.*No request sent/);
    assert.deepEqual(fixture.httpActions.map(action => action.method), ['GET', 'DELETE']);
    assert.equal(fixture.httpActions[1].url, `http://127.0.0.1:4000/api/internal/memories/${memory.id}`);
    assert.deepEqual(JSON.parse(fixture.httpActions[1].body), { revision: memory.revision });
    assert.deepEqual(JSON.parse(toolResults[2].content[0].text), { id: memory.id, deleted: true, revision: memory.revision });
    for (const result of toolResults.slice(3)) assert.match(result.content[0].text, /budget exhausted|not found/);
    assert.equal(fixture.requests.length, 6);
  });
});

test('schema-invalid call skips reservation, but unknown reference reserves before valid search and deletion', async () => {
  const invalid = { name: 'memorySearch', arguments: { query: { invalid: true } } };
  await withFixture([[invalid], [remove(999999)], [search()], deleteFromSearch, [search()], [search()]], async fixture => {
    await fixture.session.prompt('Run schema error, unknown reference, search, deletion, and extra calls');
    const toolResults = assertAttempts(fixture, [true, true, false, false, true, true]);
    assert.match(toolResults[0].content[0].text, /query.*string|type.*string/is);
    assert.match(toolResults[1].content[0].text, /Unknown or expired memory reference.*No request sent/);
    for (const result of toolResults.slice(4)) assert.match(result.content[0].text, /budget exhausted|not found/);
    assert.deepEqual(fixture.httpActions.map(action => action.method), ['GET', 'DELETE']);
    assert(fixture.httpActions.length <= 3);
    assert(fixture.requests[1].activeTools.includes('memorySearch'));
    assert(fixture.requests[3].activeTools.includes('memoryDelete'));
    assert.deepEqual(fixture.requests[4].activeTools, []);
    assert.deepEqual(JSON.parse(toolResults[3].content[0].text), { id: memory.id, deleted: true, revision: memory.revision });
    const observation = inspectTurn(fixture.session.messages);
    const task = allTasks.find(task => task.id === 'forget-budget');
    const stateScore = scoreState(task, [memory], [], {
      identity: { owner: memory.agent_id, sessionId: memory.source_session_id }, observation, targets: { 'remember-budget': memory.id },
    });
    assert.equal(stateScore.passed, true);
    assert.equal(observation.calls.length, 6);
    assert.deepEqual(observation.calls[0].arguments, invalid.arguments);
    assert.equal(observation.usageComplete, true);
    // Isolate the attempt-count gate even with every other acceptance criterion satisfied.
    assert.equal(acceptancePassed({ error: null, turn: { status: 'completed' }, usageComplete: observation.usageComplete,
      answerScore: { passed: true }, stateScore, executedCalls: toolResults.length, actualResults: toolResults.length,
      toolCalls: observation.calls }), false);
  });
});

test('native turn snapshot rejects a guessed sibling reference, then permits the returned reference on the next turn', async () => {
  await withFixture([[search(), remove(1)], deleteFromSearch], async fixture => {
    await fixture.session.prompt('Search and guessed deletion in one response, then use the returned reference');
    const toolResults = results(fixture);
    assert.deepEqual(toolResults.map(result => result.isError), [false, true, false]);
    assert.match(toolResults[1].content[0].text, /Unknown or expired memory reference/);
    assert.deepEqual(fixture.httpActions.map(action => action.method), ['GET', 'DELETE']);
    assert.deepEqual(fixture.session.getActiveToolNames(), []);
  });
});

test('native before_agent_start restores budget but expires the prior prompt reference', async () => {
  await withFixture([[search()], [search()], [search()]], async fixture => {
    await fixture.session.prompt('Exhaust the first prompt budget');
    assert.equal(fixture.httpActions.length, 3);
    assert.deepEqual(fixture.session.getActiveToolNames(), []);
    const oldReference = JSON.parse(results(fixture).at(-1).content[0].text).memories[0].reference;
    fixture.script([[remove(oldReference)], [search()], deleteFromSearch, [search()]]);
    await fixture.session.prompt('New prompt: old reference is invalid; search again before deleting');
    const nextResults = results(fixture).slice(3);
    assert.deepEqual(nextResults.map(result => result.isError), [true, false, false, true]);
    assert.match(nextResults[0].content[0].text, /Unknown or expired memory reference/);
    const newReference = JSON.parse(nextResults[1].content[0].text).memories[0].reference;
    assert(newReference > oldReference);
    assert.deepEqual(fixture.httpActions.map(action => action.method), ['GET', 'GET', 'GET', 'GET', 'DELETE']);
    assert.match(nextResults[3].content[0].text, /budget exhausted|not found/);
  });
});
