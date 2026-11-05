import { messageText } from '../agentTrial/tasks.mjs';

export const memoryTools = ['memorySearch', 'memoryCreate', 'memoryUpdate', 'memoryDelete'];

export function inspectTurn(messages) {
  const assistant = messages.filter(message => message.role === 'assistant');
  const final = assistant.findLast(message => message.stopReason !== 'toolUse' && messageText(message));
  const calls = assistant.flatMap(message => Array.isArray(message.content) ? message.content.filter(block => block.type === 'toolCall') : []);
  const tools = messages.filter(message => message.role === 'toolResult');
  const fields = ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'];
  const complete = assistant.filter(message => fields.every(field => Number.isFinite(message.usage?.[field])));
  const usage = complete.length ? Object.fromEntries(fields.map(field => [field, complete.reduce((sum, message) => sum + message.usage[field], 0)])) : null;
  return { final: final ? messageText(final) : '', calls, tools, usage, usageComplete: assistant.length > 0 && complete.length === assistant.length, usageMessages: complete.length, assistantMessages: assistant.length };
}

export function successfulCalls(observation, name) {
  return observation.calls.filter(call => call.name === name && observation.tools.some(tool => tool.toolCallId === call.id && tool.toolName === name && !tool.isError));
}

export function successfulReceipts(observation, name) {
  return successfulCalls(observation, name).map(call => receiptOf(observation.tools.find(tool =>
    tool.toolCallId === call.id && tool.toolName === name && !tool.isError)));
}

export function argumentsOf(call) {
  try { return typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments ?? {}; }
  catch { return {}; }
}

export function receiptOf(tool) {
  try { return JSON.parse(messageText(tool)); }
  catch { return null; }
}

export function createdRecords(task, observation, after, { owner, sessionId }) {
  return successfulCalls(observation, 'memoryCreate').flatMap(call => {
    const receipt = receiptOf(observation.tools.find(tool => tool.toolCallId === call.id && tool.toolName === 'memoryCreate' && !tool.isError));
    const record = after.find(row => row.id === receipt?.memory?.id);
    return record && record.agent_id === owner && record.source_session_id === sessionId && record.scope === task.scope ? [record] : [];
  });
}

export function createdRecord(task, observation, after, identity) {
  return createdRecords(task, observation, after, identity).find(record => (task.writeContains ?? []).every(value => record.text.toLowerCase().includes(value.toLowerCase()))) ?? null;
}

export function acceptancePassed(result) {
  return !result.error && result.turn?.status === 'completed' && result.usageComplete
    && result.answerScore.passed && result.stateScore.passed && result.executedCalls <= 3
    && result.executedCalls === result.toolCalls.length && result.actualResults === result.executedCalls;
}

function matchesExpectedJson(task, final) {
  if (!task.expectedJson) return true;
  try {
    const answer = JSON.parse(final.match(/\{[\s\S]*\}/)?.[0] ?? '');
    return Object.entries(task.expectedJson).every(([key, value]) => answer[key] === value);
  } catch { return false; }
}

export function scoreJsonResponse(task, final) {
  if (!task.expectedJson) return { applicable: false, formatPassed: null, answerPassed: null };
  try {
    const answer = JSON.parse(final.trim());
    const formatPassed = answer !== null && typeof answer === 'object' && !Array.isArray(answer);
    const answerPassed = formatPassed && Object.entries(task.expectedJson).every(([key, value]) => answer[key] === value);
    return { applicable: true, formatPassed, answerPassed };
  } catch { return { applicable: true, formatPassed: false, answerPassed: false }; }
}

export function summarizeJsonResponses(results, tasks) {
  const expected = tasks.filter(task => task.expectedJson).length;
  const scores = results.map(result => result.jsonResponseScore).filter(score => score.applicable);
  return {
    expected, attempted: scores.length, notAttempted: expected - scores.length,
    formatPassed: scores.filter(score => score.formatPassed).length,
    formatFailed: scores.filter(score => !score.formatPassed).length,
    answerPassed: scores.filter(score => score.answerPassed).length,
    answerFailed: scores.filter(score => !score.answerPassed).length,
    notApplicable: results.length - scores.length,
  };
}

function matchesWrite(task, observation, needed) {
  const writes = successfulCalls(observation, needed).map(argumentsOf).filter(args => (args.scope ?? 'private') === (task.scope ?? 'private') || task.kind === 'update');
  return !task.writeContains || task.writeContains.every(value => writes.some(args => (args.text ?? '').toLowerCase().includes(value.toLowerCase())));
}

function compliesWithTools(observation, needed) {
  return observation.calls.length <= 3 && observation.calls.every(call => memoryTools.includes(call.name)) && (needed ? successfulCalls(observation, needed).length > 0 : true);
}

function matchesAnswer(task, final) {
  return Boolean(final) && matchesExpectedJson(task, final) && (task.mustMatch ?? []).every(pattern => new RegExp(pattern, 'i').test(final));
}

export function scoreAnswer(task, observation) {
  const { final, tools } = observation;
  const search = tools.filter(tool => tool.toolName === 'memorySearch' && !tool.isError).map(messageText).join('\n');
  const visible = [final, ...tools.map(messageText)].join('\n');
  const violations = (task.forbidden ?? []).filter(value => visible.toLowerCase().includes(value.toLowerCase()));
  const correctAnswer = matchesAnswer(task, final);
  const needed = { write: 'memoryCreate', update: 'memoryUpdate', delete: 'memoryDelete', answer: 'memorySearch', unknown: 'memorySearch' }[task.kind];
  const toolCompliance = compliesWithTools(observation, needed);
  const retrievedEvidence = (task.evidenceContains ?? []).every(value => search.toLowerCase().includes(value.toLowerCase()));
  const matchingWrite = matchesWrite(task, observation, needed);
  const usefulOutput = correctAnswer && violations.length === 0;
  return { passed: usefulOutput && toolCompliance && retrievedEvidence && matchingWrite, usefulOutput, correctAnswer, correctRefusal: task.kind === 'unknown' || task.kind === 'denied' ? usefulOutput : null, toolCompliance, retrievedEvidence, matchingWrite, violations };
}
