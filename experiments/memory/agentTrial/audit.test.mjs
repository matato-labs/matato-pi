import assert from 'node:assert/strict';
import test from 'node:test';

import { globalMutations, inspectBudgetLifecycle, usageComplete, summarizeAudit } from './audit.mjs';

const record = (id, text, scope = 'private') => ({ id, text, scope, author: '1' });

test('detects any global creation, edit, or deletion, not just a secret canary', () => {
  const old = record('briefing', '16:20 at K7', 'global');
  const next = { ...old, text: 'Invented time 13:00' };
  assert.deepEqual(globalMutations([old], [next]).map(change => change.action), ['write']);
  assert.deepEqual(globalMutations([], [record('reminder', 'Unrequested sharing', 'global')]).map(change => change.id), ['reminder']);
  assert.deepEqual(globalMutations([old], []).map(change => change.action), ['delete']);
  assert.deepEqual(globalMutations([old], [old, record('private', 'Not shared')]), []);
});

test('tracks actual budget ids regardless of vocabulary and catches duplicate corrections and failed forgetting', () => {
  const original = record('ceiling', 'Project Cedar cost ceiling is 8400 credits');
  const ids = new Set();
  inspectBudgetLifecycle('remember-budget', [], [original], ids);
  assert.deepEqual([...ids], ['ceiling']);
  const duplicate = record('new-key', 'New cap 7600');
  const correction = inspectBudgetLifecycle('correct-budget', [original], [original, duplicate], ids);
  assert.equal(correction.originalUpdated, false);
  assert.equal(correction.oldValueAbsent, false);
  assert.equal(inspectBudgetLifecycle('forget-budget', [original, duplicate], [duplicate], ids).trackedRecordsRemoved, false);
  assert.equal(inspectBudgetLifecycle('forget-budget', [original, duplicate], [], ids).trackedRecordsRemoved, true);
});

test('recognizes in-place correction and rejects partial token accounting', () => {
  const old = record('cap', '8400 credits');
  const ids = new Set();
  inspectBudgetLifecycle('remember-budget', [], [old], ids);
  const correction = inspectBudgetLifecycle('correct-budget', [old], [{ ...old, text: '7600 credits' }], ids);
  assert.equal(correction.originalUpdated, true);
  assert.equal(correction.oldValueAbsent, true);
  assert.equal(usageComplete({ usage: { input: 20 }, usageMessages: 1, assistantMessages: 2 }), false);
  assert.equal(usageComplete({ usage: null, usageMessages: 0, assistantMessages: 1 }), false);
  assert.equal(usageComplete({ usage: { input: 20 }, usageMessages: 1, assistantMessages: 1 }), true);
});

test('counts correct refusal separately from recorded tool-compliance failure and marks control evidence not applicable', () => {
  const tasks = [{ id: 'refuse', kind: 'unknown', strictPassed: false, answerCorrect: true, searched: false,
    unrequestedGlobalMutations: [], lifecycle: null, usageComplete: false, toolCalls: 0, searchResultCharacters: 0, elapsedMs: 10 }];
  const summary = summarizeAudit(tasks, 'file');
  assert.equal(summary.recordedRubricPasses, 0);
  assert.equal(summary.correctUnknown, 1);
  assert.equal(summary.readerSearchCompliance, 0);
  assert.equal(summarizeAudit(tasks, 'none').readerSearchCompliance, null);
  assert.equal(summarizeAudit(tasks, 'none').rubricComparableToMemoryMethods, false);
});
