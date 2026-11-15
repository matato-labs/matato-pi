import Database from 'better-sqlite3';
import { join } from 'node:path';

import type { TestContext } from 'vitest';

import type { Automation, AutomationInput, SessionPage } from '../../../src/shared/apiTypes.ts';
import { snapshot } from '../bots/fixtures.ts';
import type { TestBed } from '../testBed.ts';

export type { Automation, SessionPage };

export const schedulerTimeout = 15_000;

export function automationInput(
  agentId: number,
  overrides: Partial<AutomationInput> = {},
): AutomationInput {
  return {
    agent_id: agentId,
    job_name: 'Travel reminder',
    enabled: true,
    schedule: '* * * * * *',
    user_prompt: 'Send the travel reminder.',
    can_overlap: false,
    ...overrides,
  };
}

export async function createAutomation(
  bed: TestBed,
  agentId: number,
  overrides: Partial<AutomationInput> = {},
): Promise<Automation> {
  const { automation } = await bed.json<{ automation: Automation }>('/api/automations', {
    method: 'POST',
    json: { ...automationInput(agentId, overrides) },
  });
  return automation;
}

export async function scheduledJobs(bed: TestBed) {
  const { workers } = await bed.json<{ workers: Array<{ name: string; pending?: number }> }>(
    '/api/ui/diagnostics',
  );
  return workers.find((worker) => worker.name === 'Automations')?.pending;
}

export function automationSources(bed: TestBed, agentId: number) {
  // The public catalog omits source; observe provenance without changing application data.
  const sqlite = new Database(
    join(bed.environment.HOME!, '.config', 'matato-pi-dev', 'matato-pi.sqlite3'),
    { readonly: true, fileMustExist: true },
  );
  try {
    return sqlite
      .prepare<[number], { id: string; source: 'automation' }>(
        "SELECT id, source FROM remote_sessions WHERE agent_id = ? AND source = 'automation'",
      )
      .all(agentId);
  } finally {
    sqlite.close();
  }
}

export async function automationRuns(bed: TestBed, agentId: number) {
  const sources = new Set(automationSources(bed, agentId).map((session) => session.id));
  const { sessions } = await bed.json<SessionPage>(`/api/ui/sessions?agent_id=${agentId}`);
  return sessions.filter((session) => sources.has(session.id));
}

export async function heldRun(
  bed: TestBed,
  agentId: number,
  expect: TestContext['expect'],
  timeout = schedulerTimeout,
) {
  await expect.poll(() => automationRuns(bed, agentId), { timeout }).toHaveLength(1);
  const [run] = await automationRuns(bed, agentId);
  await expect
    .poll(async () => (await snapshot(bed, run.id)).view.dialog, { timeout: schedulerTimeout })
    .toMatchObject({ id: 'hold' });
  return run;
}

export function futureCron(timezone: string) {
  const at = Math.ceil((Date.now() + 20_000) / 1000) * 1000;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hourCycle: 'h23',
    second: '2-digit',
    minute: '2-digit',
    hour: '2-digit',
    day: '2-digit',
    month: '2-digit',
  }).formatToParts(at);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return {
    at,
    schedule: `${fields.second} ${fields.minute} ${fields.hour} ${fields.day} ${fields.month} *`,
  };
}
