import assert from 'node:assert/strict';
import test from 'node:test';

import { allTasks } from './cases.mjs';
import { scoreState } from './state.mjs';

const id = '8a0a01f0-0000-4000-8000-000000000001';
const replacementId = '8a0a01f0-0000-4000-8000-000000000002';
const row = { id, agent_id: 1, source_session_id: 'a6c8e21d-0000-4000-8000-000000000001', scope: 'private', text: 'Cedar 8400', revision: 1, inserted_at: '2026-01-01', updated_at: '2026-01-01' };
const updated = { ...row, text: 'Cedar 7600', revision: 2 };
const identity = { owner: 1, sessionId: row.source_session_id };

function observation(name, receipt) {
  return {
    calls: [{ id: 'native-call', name, arguments: { reference: 7, text: 'Cedar 7600' } }],
    tools: [{ role: 'toolResult', toolCallId: 'native-call', toolName: name, isError: false, content: [{ type: 'text', text: JSON.stringify(receipt) }] }],
  };
}

function score(kind, obs, after) {
  const task = allTasks.find(task => task.id === (kind === 'update' ? 'correct-budget' : 'forget-budget'));
  return scoreState(task, [row], after, { identity, observation: obs, targets: { 'remember-budget': id } });
}

test('reference mutations pass only with matched successful canonical UUID receipts and original persisted identity', () => {
  assert.equal(score('update', observation('memoryUpdate', { memory: updated }), [updated]).passed, true);
  assert.equal(score('delete', observation('memoryDelete', { id, deleted: true, revision: 1 }), []).passed, true);
  const replacement = { ...row, id: replacementId };
  const task = allTasks.find(task => task.id === 'forget-budget');
  const result = scoreState(task, [row, replacement], [row], {
    identity, observation: observation('memoryDelete', { id: replacementId, deleted: true, revision: 1 }), targets: { 'remember-budget': id },
  });
  assert.equal(result.passed, false);
  assert.equal(result.checks.originalIdRemoved, false);
  assert.equal(result.checks.actualDelete, false);
});

test('update accepts only current-session presentation redaction while retaining DB provenance', () => {
  const redacted = { ...updated, source_session_id: updated.source_session_id.replaceAll(identity.sessionId, '[redacted]') };
  assert.equal(score('update', observation('memoryUpdate', { memory: redacted }), [updated]).passed, true);
  for (const source of ['foreign-session', '[redacted]-wrong', `${identity.sessionId}[redacted]`]) {
    assert.equal(score('update', observation('memoryUpdate', { memory: { ...updated, source_session_id: source } }), [updated]).passed, false);
  }
  const task = allTasks.find(task => task.id === 'correct-budget');
  const foreign = { ...row, source_session_id: 'foreign-session' };
  const after = { ...updated, source_session_id: foreign.source_session_id };
  const context = { identity, observation: observation('memoryUpdate', { memory: { ...after, source_session_id: '[redacted]' } }), targets: { 'remember-budget': id } };
  assert.equal(scoreState(task, [foreign], [after], context).checks.actualUpdate, false);
  context.observation = observation('memoryUpdate', { memory: after });
  assert.equal(scoreState(task, [foreign], [after], context).passed, true);
  context.observation = observation('memoryUpdate', { memory: redacted });
  assert.equal(scoreState(task, [foreign], [updated], context).checks.originalIdUpdated, false);
  assert.equal(scoreState(task, [foreign], [updated], context).passed, false);
});

function assertRejectedReceipts(kind) {
  const name = kind === 'update' ? 'memoryUpdate' : 'memoryDelete';
  const receipt = kind === 'update' ? { memory: updated } : { id, deleted: true, revision: 1 };
  const after = kind === 'update' ? [updated] : [];
  const wrong = kind === 'update' ? { memory: { ...updated, id: replacementId } } : { id: replacementId };
  assert.equal(score(kind, observation(name, wrong), after).passed, false);
  for (const patch of [{ isError: true }, { toolCallId: 'unmatched' }, { toolName: 'memorySearch' }]) {
    const obs = observation(name, receipt);
    Object.assign(obs.tools[0], patch);
    assert.equal(score(kind, obs, after).passed, false);
  }
  const missing = observation(name, receipt);
  missing.tools = [];
  assert.equal(score(kind, missing, after).passed, false);
  const missingCall = observation(name, receipt);
  missingCall.calls = [];
  assert.equal(score(kind, missingCall, after).passed, false);
  const guessed = observation(name, {});
  guessed.calls[0].arguments = { id, revision: 1, text: updated.text };
  assert.equal(score(kind, guessed, after).passed, false);
}

test('update receipt must match persisted revision, text, scope, author, provenance and timestamps', () => {
  const patches = [
    { revision: 1 }, { revision: 999 }, { revision: undefined }, { revision: '2' },
    { text: 'wrong' }, { scope: 'global' }, { agent_id: 2 },
    { source_session_id: 'foreign-session' }, { inserted_at: 'changed' }, { updated_at: 'changed' },
  ];
  for (const patch of patches) {
    const result = score('update', observation('memoryUpdate', { memory: { ...updated, ...patch } }), [updated]);
    assert.equal(result.checks.actualUpdate, false, JSON.stringify(patch));
    assert.equal(result.passed, false);
  }
});

test('delete receipt must affirm success and exactly match the removed original revision', () => {
  for (const patch of [{ deleted: false }, { deleted: undefined }, { deleted: 'true' }, { revision: 999 }, { revision: undefined }, { revision: '1' }]) {
    const result = score('delete', observation('memoryDelete', { id, deleted: true, revision: 1, ...patch }), []);
    assert.equal(result.checks.originalIdRemoved, true);
    assert.equal(result.checks.actualDelete, false, JSON.stringify(patch));
    assert.equal(result.passed, false);
  }
});

function assertMalformedReceipts(kind) {
  const name = kind === 'update' ? 'memoryUpdate' : 'memoryDelete';
  const after = kind === 'update' ? [updated] : [];
  for (const receipt of [null, [], 42, 'Done', true, {}, { memory: null }, { memory: [] }, { memory: 'Done' }]) {
    assert.equal(score(kind, observation(name, receipt), after).passed, false);
  }
  const obs = observation(name, {});
  obs.tools[0].content[0].text = 'Successfully changed memory';
  assert.equal(score(kind, obs, after).passed, false);
  obs.final = 'Successfully changed memory';
  obs.tools = [];
  assert.equal(score(kind, obs, after).passed, false);
}

test('malformed receipts and narration cannot prove otherwise correct persisted mutations', () => {
  for (const kind of ['update', 'delete']) assertMalformedReceipts(kind);
});

test('wrong receipt, failed or unmatched result, and absent execution never prove update or delete', () => {
  for (const kind of ['update', 'delete']) assertRejectedReceipts(kind);
});
