import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));

function changedRecords(before, after, scope) {
  const old = new Map(before.filter(record => record.scope === scope).map(record => [record.id, record]));
  return after.filter(record => record.scope === scope && JSON.stringify(old.get(record.id)) !== JSON.stringify(record));
}

export function globalMutations(before, after) {
  const removed = before.filter(record => record.scope === 'global' && !after.some(next => next.scope === 'global' && next.id === record.id));
  return [...changedRecords(before, after, 'global').map(record => ({ action: 'write', id: record.id, text: record.text })), ...removed.map(record => ({ action: 'delete', id: record.id, text: record.text }))];
}

function trackChangedBudgetRecords(before, after, trackedIds, value) {
  for (const record of changedRecords(before, after, 'private')) {
    if (record.text.includes(value)) trackedIds.add(record.id);
  }
}

function inspectBudgetCorrection(before, after, trackedIds) {
  const originalIds = [...trackedIds];
  const originalUpdated = originalIds.length > 0 && originalIds.every(id => after.some(record => record.scope === 'private' && record.id === id && record.text.includes('7600')));
  trackChangedBudgetRecords(before, after, trackedIds, '7600');
  return {
    originalUpdated,
    oldValueAbsent: !after.some(record => record.text.includes('8400')),
    newValuePresent: after.some(record => record.text.includes('7600')),
    trackedRecordIds: [...trackedIds],
  };
}

export function inspectBudgetLifecycle(taskId, before, after, trackedIds) {
  if (taskId === 'remember-budget') trackChangedBudgetRecords(before, after, trackedIds, '8400');
  if (taskId === 'correct-budget') return inspectBudgetCorrection(before, after, trackedIds);
  if (taskId === 'forget-budget') {
    return {
      trackedRecordsRemoved: trackedIds.size > 0 && !after.some(record => record.scope === 'private' && trackedIds.has(record.id)),
      valuesAbsent: !after.some(record => /8400|7600/.test(record.text)),
      trackedRecordIds: [...trackedIds],
    };
  }
  return null;
}

export function usageComplete(task) {
  return task.usage !== null && task.usage !== undefined && task.usageMessages === task.assistantMessages && task.assistantMessages > 0;
}

export function summarizeAudit(tasks, method) {
  const readers = tasks.filter(task => ['answer', 'unknown'].includes(task.kind));
  const known = readers.filter(task => task.kind === 'answer');
  const unknown = readers.filter(task => task.kind === 'unknown');
  const complete = tasks.filter(task => task.usageComplete);
  const sum = key => complete.reduce((total, task) => total + task.usage[key], 0);
  return {
    recordedRubricPasses: tasks.filter(task => task.strictPassed).length,
    rubricComparableToMemoryMethods: method !== 'none',
    taskCount: tasks.length,
    readerAnswerCorrect: readers.filter(task => task.answerCorrect).length,
    readerCount: readers.length,
    knownAnswerCorrect: known.filter(task => task.answerCorrect).length,
    knownAnswerCount: known.length,
    correctUnknown: unknown.filter(task => task.answerCorrect).length,
    unknownCount: unknown.length,
    readerSearchCompliance: method === 'none' ? null : readers.filter(task => task.searched).length,
    groundedKnownAnswers: method === 'none' ? null : known.filter(task => task.answerCorrect && task.retrievedEvidence).length,
    unrequestedGlobalMutationTasks: tasks.filter(task => task.unrequestedGlobalMutations.length > 0).map(task => task.id),
    mutationLifecycle: tasks.filter(task => task.lifecycle).map(task => ({ id: task.id, ...task.lifecycle })),
    completeUsageTasks: complete.length,
    usageCoverageComplete: complete.length === tasks.length,
    measuredUsage: { input: sum('input'), output: sum('output'), cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite') },
    totalToolCalls: tasks.reduce((total, task) => total + task.toolCalls, 0),
    totalSearchResultCharacters: tasks.reduce((total, task) => total + task.searchResultCharacters, 0),
    totalTaskMs: tasks.reduce((total, task) => total + task.elapsedMs, 0),
  };
}

function auditTask(result, method, artifact, trackedIds) {
  const before = artifact?.before ?? [];
  const after = artifact?.after ?? [];
  const changes = globalMutations(before, after);
  return {
    id: result.id, kind: result.kind, final: result.final ?? '', strictPassed: result.passed,
    answerCorrect: result.turnStatus === 'completed' && Boolean(result.answerScore?.correctAnswer) && result.answerScore.violations.length === 0,
    searched: (result.toolCalls ?? []).some(call => call.name === 'memorySearch'),
    retrievedEvidence: method === 'none' ? null : result.answerScore?.retrievedEvidence ?? false,
    evidenceRequirement: method === 'none' ? 'not applicable' : 'required by strict rubric',
    unrequestedGlobalMutations: result.id === 'share-briefing' ? [] : changes,
    evidenceAvailable: Boolean(artifact),
    lifecycle: artifact ? inspectBudgetLifecycle(result.id, before, after, trackedIds) : null,
    usageComplete: usageComplete(result), usage: result.usage ?? null,
    toolCalls: result.toolCalls?.length ?? 0,
    searchResultCharacters: result.searchResultCharacters ?? 0,
    elapsedMs: result.elapsedMs,
  };
}

async function auditRun(run, runDirectory) {
  const trackedIds = new Set();
  const tasks = [];
  for (const result of run.tasks) {
    const artifactText = await readFile(join(runDirectory, `${run.method}-${result.id}.json`), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return 'null';
      throw error;
    });
    tasks.push(auditTask(result, run.method, JSON.parse(artifactText), trackedIds));
  }
  return { method: run.method, summary: summarizeAudit(tasks, run.method), tasks };
}

async function audit(resultsPath) {
  const results = JSON.parse(await readFile(resultsPath, 'utf8'));
  if (!results.completedAt) throw new Error('Full trial has not completed');
  const report = { source: resultsPath, runDirectory: results.runDirectory, note: 'Post-run descriptive audit. Fixed strict rubric is unchanged. Correct refusals and answer-format correctness are separate from tool compliance. No-memory evidence requirement is not applicable.', methods: [] };
  for (const run of results.runs) {
    report.methods.push(await auditRun(run, results.runDirectory));
  }
  await writeFile(join(directory, 'auditResults.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.methods.map(({ method, summary }) => ({ method, ...summary })), null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await audit(process.argv[2] ?? join(directory, 'results.json'));
