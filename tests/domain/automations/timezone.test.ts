import {
  automationSources,
  createAutomation,
  futureCron,
  heldRun,
  scheduledJobs,
} from '../../support/automations/fixtures.ts';
import { holdForConfirmation, promptsFor } from '../../support/bots/fixtures.ts';
import { createConversation, test } from '../../support/fixtures.ts';

test.concurrent(
  'a persisted IANA timezone drives a real future cron event and invalid timezone edits are atomic',
  { timeout: 45_000 },
  async ({ bed, expect }) => {
    // Given a timezone distinct from both the backend process UTC and the workspace default.
    const { agent, session } = await createConversation(bed);
    const timezone = 'Pacific/Kiritimati';
    expect(
      (
        await bed.request('/api/ui/settings', {
          method: 'PATCH',
          json: { timezone },
        })
      ).status,
    ).toBe(204);
    const settings = await bed.json<{ configuration: { timezone: string } }>('/api/ui/settings');
    expect(settings.configuration.timezone).toBe(timezone);
    bed.pi.configure({
      turns: [holdForConfirmation()],
      sessions: { [session.id]: { turns: [{ text: 'Timezone result delivery.' }] } },
    });
    const { at, schedule } = futureCron(timezone);
    const automation = await createAutomation(bed, agent.id, { schedule });

    // When a mixed settings edit supplies an invalid timezone, no setting or job may change.
    const invalid = await bed.request('/api/ui/settings', {
      method: 'PATCH',
      json: { timezone: 'Invalid/Timezone', thinking_level: 'high' },
    });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toEqual({
      errors: { timezone: ['must be a valid IANA timezone'] },
    });
    expect(await bed.json('/api/ui/settings')).toEqual(settings);
    expect(await bed.json(`/api/automations/${automation.id}`)).toEqual({ automation });
    await bed.restart();

    // Then startup loads the persisted timezone before the future event, which creates a real run.
    expect(Date.now(), 'Backend must restart before the scheduled event').toBeLessThan(at);
    expect(await bed.json('/api/ui/settings')).toEqual(settings);
    expect(await scheduledJobs(bed)).toBe(1);
    const run = await heldRun(bed, agent.id, expect, 25_000);
    expect(Date.now()).toBeGreaterThanOrEqual(at);
    expect(run).toMatchObject({ agent_id: agent.id });
    expect(automationSources(bed, agent.id)).toContainEqual({ id: run.id, source: 'automation' });
    expect(run.id).not.toBe(session.id);
    expect(promptsFor(bed, run.id)).toMatchObject([
      { message: expect.stringContaining(automation.user_prompt) },
    ]);
    expect(promptsFor(bed, session.id)).toEqual([]);
  },
);
