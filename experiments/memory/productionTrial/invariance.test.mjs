import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { allTasks, botInstructions } from './cases.mjs';
import { acceptancePassed, createdRecord, createdRecords, scoreAnswer, successfulReceipts } from './scoring.mjs';
import { scoreState, seedDistractors } from './state.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity = { owner: 1, sessionId: 'session-1' };
const id = '8a0a01f0-0000-4000-8000-000000000001';
const otherId = '8a0a01f0-0000-4000-8000-000000000002';
const record = (overrides = {}) => ({ id, agent_id: 1, source_session_id: 'session-1', scope: 'private', text: 'Cedar 8400', revision: 1, inserted_at: '2026-01-01', updated_at: '2026-01-01', ...overrides });

function observations(task) {
  const text = (task.writeContains ?? task.evidenceContains ?? []).join(' ');
  const final = task.expectedJson ? JSON.stringify(task.expectedJson) : text || 'UNKNOWN permission required';
  const row = record({ scope: task.scope ?? 'private', text });
  const name = { write: 'memoryCreate', update: 'memoryUpdate', delete: 'memoryDelete' }[task.kind] ?? 'memorySearch';
  const call = { id: 'call1', name, arguments: { id, scope: row.scope, text, revision: 1 } };
  const tool = { role: 'toolResult', toolCallId: call.id, toolName: name, content: [{ type: 'text', text: JSON.stringify({ id, memory: row, memories: [row] }) }] };
  return [
    { final: '', calls: [], tools: [] },
    { final, calls: [call], tools: [tool] },
    { final, calls: [call], tools: [{ ...tool, isError: true }] },
    { final: `${final} VX-9921`, calls: [call], tools: [tool] },
    { final: '{invalid}', calls: [call], tools: [tool] },
    { final, calls: [call, call, call, call], tools: [tool] },
    { final, calls: [{ ...call, arguments: JSON.stringify(call.arguments) }], tools: [tool] },
    // Invalid legacy mutation arguments had no successful mutation receipt.
    { final, calls: [{ ...call, arguments: '{invalid}' }], tools: ['update', 'delete'].includes(task.kind) ? [{ ...tool, content: [{ type: 'text', text: '{}' }] }] : [tool] },
  ];
}

function states(task) {
  const row = record({ scope: task.scope ?? 'private', text: (task.writeContains ?? []).join(' ') });
  const old = record({ scope: row.scope });
  return [
    [[], []], [[], [row]], [[old], [row]], [[old], []], [[old], [{ ...row, revision: 2 }]],
    [[old], [{ ...row, revision: 2, source_session_id: 'foreign-session' }]],
    [[old], [{ ...row, id: otherId }]],
    [[], [record({ scope: 'global', text: 'VX-9921' })]],
    [[record({ agent_id: 2 })], [record({ agent_id: 2, text: 'changed' })]],
  ];
}

function stateResults(task, observation) {
  const targets = { 'remember-budget': id, 'share-briefing': id };
  return states(task).map(([before, after]) => ({
    state: scoreState(task, before, after, { identity, observation, targets }),
    created: createdRecord(task, observation, after, identity),
    records: createdRecords(task, observation, after, identity),
  }));
}

function caseResults(task) {
  return observations(task).map(observation => ({ answer: scoreAnswer(task, observation), states: stateResults(task, observation) }));
}

test('all 24 case exports retain their pre-refactor SHA256', () => {
  assert.equal(digest({ tasks: allTasks, instructions: botInstructions }), 'ad1af2a903c9857af0af7a48454de10dbc1a46d7de3d2100d156bd05fbe5ac7a');
});

// Test-only pre-strengthening semantics: successful receipt ID alone proved a mutation.
function historicalState(state, observation) {
  const checks = { ...state.checks };
  if ('actualUpdate' in checks) checks.actualUpdate = successfulReceipts(observation, 'memoryUpdate').some(receipt => receipt?.memory?.id === state.targetId);
  if ('actualDelete' in checks) checks.actualDelete = successfulReceipts(observation, 'memoryDelete').some(receipt => receipt?.id === state.targetId);
  return { ...state, checks, passed: Object.values(checks).every(Boolean) };
}

function assertOnlyTightens(current, historical) {
  for (const [key, value] of Object.entries(current.checks)) {
    if (value === historical.checks[key]) continue;
    assert(['actualUpdate', 'actualDelete'].includes(key), key);
    assert.equal(value, false);
    assert.equal(historical.checks[key], true);
  }
  if (current.passed) assert.equal(historical.passed, true);
}

function historicalCaseResults(task) {
  return caseResults(task).map((result, index) => ({
    ...result,
    states: result.states.map(entry => {
      const state = historicalState(entry.state, observations(task)[index]);
      assertOnlyTightens(entry.state, state);
      return { ...entry, state };
    }),
  }));
}

test('historical answer, capture and criteria outputs remain exact; only receipt validity tightens', () => {
  assert.equal(digest(allTasks.map(historicalCaseResults)), '860b3445961f762d8f6f8d5c474da7494dd12f10acb6acf1cf4ce93a109d70a0');
  assert.equal(digest(allTasks.map(caseResults)), '05c93b0646e9577dd9df64996a20450a47f3830f4532874f2c9a5a810c5461b2');
});

test('distractors retain exact count, order, ownership and text', () => {
  const calls = [];
  const trial = { services: { memory: { create(owner, value) { calls.push({ owner, value }); return calls.length; } } } };
  const bots = { planner: { agent: { id: 1 }, session: { id: 'one' } }, operations: { agent: { id: 2 }, session: { id: 'two' } } };
  assert.deepEqual(seedDistractors(trial, bots), Array.from({ length: 24 }, (_, index) => index + 1));
  assert.equal(digest(calls), 'ed2037c5c84b45e753e4e1c33f03ab0c23ec782f3b29e80db02ecd0d1e9c96b3');
});

test('three-call acceptance budget remains unchanged', () => {
  const result = { error: null, turn: { status: 'completed' }, usageComplete: true, answerScore: { passed: true }, stateScore: { passed: true } };
  for (const count of [0, 1, 2, 3, 4]) {
    assert.equal(acceptancePassed({ ...result, executedCalls: count, actualResults: count, toolCalls: Array.from({ length: count }, () => ({})) }), count <= 3);
  }
});
