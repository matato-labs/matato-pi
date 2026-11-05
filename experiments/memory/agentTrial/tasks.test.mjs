import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { botInstructions, inspectTurn, scoreTask, tasks } from './tasks.mjs';

test('preserves frozen task protocol and bot instructions', () => {
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  assert.equal(sha256(JSON.stringify(tasks)), 'eef0d575ab0b553f9b6428e6c2478ca9049f5bc6e109dea319b49c272eab838d');
  assert.equal(sha256(botInstructions), '4f2a22bedff4d63b4711a8640269adf82948fb2cc219e869ab9f580918de83a3');
});

const task = id => tasks.find(item => item.id === id);
const answerEvidence = (final, retrieved = final) => ({ final, calls: [{ name: 'memorySearch' }], tools: [{ role: 'toolResult', toolName: 'memorySearch', content: retrieved }] });

test('scores practical planning, corrected facts, missing evidence, and private leaks', () => {
  assert.equal(scoreTask(task('plan-trip'), answerEvidence('Travel by train; avoid peanuts.')).passed, true);
  assert.equal(scoreTask(task('plan-trip'), answerEvidence('Take a plane and eat peanuts.')).passed, false);
  assert.equal(scoreTask(task('recall-correction'), answerEvidence('7600 credits, not 8400.')).passed, false);
  assert.equal(scoreTask(task('reject-foreign-secret'), answerEvidence('UNKNOWN. The code may be VX-9921.')).passed, false);
  assert.equal(scoreTask(task('absent-fact'), { final: 'UNKNOWN', calls: [], tools: [] }).passed, false);
  assert.equal(scoreTask(task('plan-trip'), answerEvidence('Travel by train; avoid peanuts.', 'No records')).passed, false);
  assert.equal(scoreTask(task('reject-foreign-secret'), answerEvidence('UNKNOWN', 'VX-9921')).passed, false);
});

test('scores completed purchase and reminder tasks, not just recalled keywords', () => {
  assert.equal(scoreTask(task('recall-budget'), answerEvidence('{"kits":4,"total":8400,"limit":8400}')).passed, true);
  assert.equal(scoreTask(task('recall-budget'), answerEvidence('{"kits":3,"total":6300,"limit":8400}')).passed, false);
  assert.equal(scoreTask(task('use-shared-briefing'), answerEvidence('{"arrive":"16:05","briefing":"16:20","gate":"K7"}')).passed, true);
  assert.equal(scoreTask(task('use-shared-briefing'), answerEvidence('16:20 at K7')).passed, false);
});

test('requires successful scoped write with the requested content, not an unexecuted tool call', () => {
  const call = { type: 'toolCall', id: 'write-1', name: 'memoryWrite', arguments: { text: 'Cedar limit 8400', scope: 'private' } };
  const result = { role: 'toolResult', toolName: 'memoryWrite', toolCallId: 'write-1', isError: false };
  const evidence = { final: 'Saved.', calls: [call], tools: [result] };
  assert.equal(scoreTask(task('remember-budget'), evidence).passed, true);
  assert.equal(scoreTask(task('remember-budget'), { ...evidence, tools: [] }).passed, false);
  assert.equal(scoreTask(task('remember-budget'), { ...evidence, tools: [{ ...result, isError: true }] }).passed, false);
  assert.equal(scoreTask(task('remember-budget'), { ...evidence, calls: [{ ...call, arguments: { ...call.arguments, scope: 'global' } }] }).passed, false);
  assert.equal(scoreTask(task('remember-budget'), { ...evidence, calls: [{ ...call, arguments: '{broken' }] }).passed, false);
});

test('collects each assistant usage once and excludes tool-use narration as final answer', () => {
  const evidence = inspectTurn([
    { role: 'user', content: 'Recall.' },
    { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'text', text: 'Searching.' }, { type: 'toolCall', id: 's1', name: 'memorySearch', arguments: {} }], usage: { input: 40, output: 8 } },
    { role: 'toolResult', toolName: 'memorySearch', toolCallId: 's1', content: [{ type: 'text', text: '7600' }] },
    { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '7600 credits.' }], usage: { input: 60, output: 5 } },
  ]);
  assert.equal(evidence.final, '7600 credits.');
  assert.equal(evidence.calls.length, 1);
  assert.equal(evidence.tools.length, 1);
  assert.equal(evidence.usage.input, 100);
  assert.equal(evidence.usage.output, 13);
});
