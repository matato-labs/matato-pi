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
  'cron skips an active non-overlapping job and starts independent runs after overlap is enabled',
  { timeout: 70_000 },
  async ({ bed, expect }) => {
    // Given two per-second jobs; the witness can overlap while the target holds its first turn.
    const target = await createConversation(bed);
    const witness = await createConversation(bed, { name: 'Scheduler witness' });
    bed.pi.configure({
      turns: [holdForConfirmation()],
      sessions: {
        [target.session.id]: { turns: [{ text: 'Target result delivery.' }] },
        [witness.session.id]: { turns: [{ text: 'Witness result delivery.' }] },
      },
    });
    const automation = await createAutomation(bed, target.agent.id);
    const clock = await createAutomation(bed, witness.agent.id, {
      job_name: 'Overlapping scheduler witness',
      can_overlap: true,
    });
    const first = await heldRun(bed, target.agent.id, expect);
    const before = (await automationRuns(bed, witness.agent.id)).length;

    // When at least three further real cron events occur, the target must still have only one run.
    await expect
      .poll(async () => (await automationRuns(bed, witness.agent.id)).length, {
        timeout: schedulerTimeout,
      })
      .toBeGreaterThanOrEqual(before + 3);
    expect((await automationRuns(bed, target.agent.id)).map((run) => run.id)).toEqual([first.id]);
    expect((await snapshot(bed, first.id)).view.dialog).toMatchObject({ id: 'hold' });
    expect(promptsFor(bed, first.id)).toHaveLength(1);
    expect(promptsFor(bed, target.session.id)).toEqual([]);

    // When an HTTP edit enables overlap, the five-second refresh installs it without releasing the hold.
    const updated = await bed.request(`/api/automations/${automation.id}`, {
      method: 'PATCH',
      json: { can_overlap: true },
    });
    expect(updated.status).toBe(200);
    await expect
      .poll(async () => (await automationRuns(bed, target.agent.id)).length, {
        timeout: schedulerTimeout,
      })
      .toBeGreaterThanOrEqual(3);
    for (const job of [automation, clock]) {
      expect(
        (
          await bed.request(`/api/automations/${job.id}`, {
            method: 'PATCH',
            json: { enabled: false },
          })
        ).status,
      ).toBe(200);
    }
    await expect.poll(() => scheduledJobs(bed), { timeout: schedulerTimeout }).toBe(0);

    // Then each overlapping run owns a distinct public session and a separately held Pi turn.
    const runs = await automationRuns(bed, target.agent.id);
    expect(runs.length).toBeGreaterThanOrEqual(3);
    expect(new Set(runs.map((run) => run.id)).size).toBe(runs.length);
    for (const run of runs) {
      expect(run.id).not.toBe(target.session.id);
      await expect
        .poll(async () => (await snapshot(bed, run.id)).view.dialog, { timeout: schedulerTimeout })
        .toMatchObject({ id: 'hold' });
      expect(promptsFor(bed, run.id)).toHaveLength(1);
    }
    expect(promptsFor(bed, target.session.id)).toEqual([]);
    expect((await snapshot(bed, target.session.id)).view.messages).toEqual([]);
  },
);
