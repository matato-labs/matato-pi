import type { Automation } from '../../support/automations/fixtures.ts';
import {
  automationRuns,
  createAutomation,
  heldRun,
  scheduledJobs,
  schedulerTimeout,
} from '../../support/automations/fixtures.ts';
import { holdForConfirmation, promptsFor, snapshot } from '../../support/bots/fixtures.ts';
import { createConversation, test } from '../../support/fixtures.ts';

test.concurrent(
  'disabled and deleted jobs stop scheduling and stay stopped across backend restart',
  { timeout: 70_000 },
  async ({ bed, expect }) => {
    // Given two jobs proven active by real scheduled turns, plus an unrelated witness bot.
    const disabledOwner = await createConversation(bed);
    const deletedOwner = await createConversation(bed, { name: 'Deleted job owner' });
    const witness = await createConversation(bed, { name: 'Restart scheduler witness' });
    bed.pi.configure({
      turns: [holdForConfirmation()],
      sessions: {
        [disabledOwner.session.id]: { turns: [{ text: 'Disabled owner result.' }] },
        [deletedOwner.session.id]: { turns: [{ text: 'Deleted owner result.' }] },
        [witness.session.id]: { turns: [{ text: 'Witness result.' }] },
      },
    });
    const disabledJob = await createAutomation(bed, disabledOwner.agent.id);
    const deletedJob = await createAutomation(bed, deletedOwner.agent.id, {
      job_name: 'Delete me',
    });
    const disabledRun = await heldRun(bed, disabledOwner.agent.id, expect);
    const deletedRun = await heldRun(bed, deletedOwner.agent.id, expect);

    // When HTTP edits disable one job and delete the other, the real refresh removes both schedules.
    expect(
      (
        await bed.request(`/api/automations/${disabledJob.id}`, {
          method: 'PATCH',
          json: { enabled: false },
        })
      ).status,
    ).toBe(200);
    expect(
      (await bed.request(`/api/automations/${deletedJob.id}`, { method: 'DELETE' })).status,
    ).toBe(204);
    await expect.poll(() => scheduledJobs(bed), { timeout: schedulerTimeout }).toBe(0);
    expect((await snapshot(bed, disabledRun.id)).view.dialog).toMatchObject({ id: 'hold' });
    expect((await snapshot(bed, deletedRun.id)).view.dialog).toMatchObject({ id: 'hold' });
    expect((await automationRuns(bed, disabledOwner.agent.id)).map((run) => run.id)).toEqual([
      disabledRun.id,
    ]);
    expect((await automationRuns(bed, deletedOwner.agent.id)).map((run) => run.id)).toEqual([
      deletedRun.id,
    ]);
    const retainedDisabled = (await snapshot(bed, disabledRun.id)).view.messages;
    const retainedDeleted = (await snapshot(bed, deletedRun.id)).view.messages;
    await bed.restart();
    expect(await scheduledJobs(bed)).toBe(0);
    expect(await bed.json('/api/automations')).toEqual({
      automations: [{ ...disabledJob, enabled: false }],
    });
    expect((await bed.request(`/api/automations/${deletedJob.id}`)).status).toBe(404);

    // Then several real post-restart events for another job prove the stopped jobs cannot recur.
    await createAutomation(bed, witness.agent.id, {
      job_name: 'Restart witness',
      can_overlap: true,
    });
    await expect
      .poll(async () => (await automationRuns(bed, witness.agent.id)).length, {
        timeout: schedulerTimeout,
      })
      .toBeGreaterThanOrEqual(3);
    expect((await automationRuns(bed, disabledOwner.agent.id)).map((run) => run.id)).toEqual([
      disabledRun.id,
    ]);
    expect((await automationRuns(bed, deletedOwner.agent.id)).map((run) => run.id)).toEqual([
      deletedRun.id,
    ]);
    expect((await snapshot(bed, disabledRun.id)).view.messages).toEqual(retainedDisabled);
    expect((await snapshot(bed, deletedRun.id)).view.messages).toEqual(retainedDeleted);
    expect(promptsFor(bed, disabledRun.id)).toHaveLength(1);
    expect(promptsFor(bed, deletedRun.id)).toHaveLength(1);
    expect(promptsFor(bed, disabledOwner.session.id)).toEqual([]);
    expect(promptsFor(bed, deletedOwner.session.id)).toEqual([]);
    expect((await snapshot(bed, disabledOwner.session.id)).view.messages).toEqual([]);
    expect((await snapshot(bed, deletedOwner.session.id)).view.messages).toEqual([]);
    const { automations } = await bed.json<{ automations: Array<Automation> }>('/api/automations');
    expect(automations.find((job) => job.id === disabledJob.id)?.enabled).toBe(false);
    expect(automations.some((job) => job.id === deletedJob.id)).toBe(false);
  },
);
