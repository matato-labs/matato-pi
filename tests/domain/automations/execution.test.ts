import {
  automationRuns,
  automationSources,
  createAutomation,
  heldRun,
  scheduledJobs,
  schedulerTimeout,
} from '../../support/automations/fixtures.ts';
import {
  confirmTurn,
  holdForConfirmation,
  promptsFor,
  recordsFor,
  snapshot,
  submitPrompt,
} from '../../support/bots/fixtures.ts';
import { createConversation, test } from '../../support/fixtures.ts';

test.concurrent(
  'a real cron event runs with automation context in a separate session and retains both histories',
  { timeout: 60_000 },
  async ({ bed, expect }) => {
    // Given existing conversation history and distinct scripts for scheduled work and result delivery.
    const { agent, session } = await createConversation(bed);
    bed.pi.configure({
      turns: [holdForConfirmation('Scheduled research found three museums.')],
      sessions: {
        [session.id]: {
          turns: [
            { text: 'Original travel advice.' },
            { text: 'Here are the scheduled findings.' },
          ],
        },
      },
    });
    await submitPrompt(bed, session.id, 'Remember the original travel plan.');
    await expect
      .poll(async () => (await snapshot(bed, session.id)).view.messages, { timeout: 5000 })
      .toHaveLength(2);
    const automation = await createAutomation(bed, agent.id);

    // When the real scheduler starts a run, disabling future events does not cancel that run.
    const run = await heldRun(bed, agent.id, expect);
    expect(automation.session_id).toBe(session.id);
    expect(run).toMatchObject({ agent_id: agent.id });
    expect(automationSources(bed, agent.id)).toContainEqual({ id: run.id, source: 'automation' });
    expect(run.id).not.toBe(session.id);
    expect(promptsFor(bed, run.id)).toMatchObject([
      {
        message: `[MATATO_PI_HOST_CONTEXT]\n{"origin":"automation"}\n[/MATATO_PI_HOST_CONTEXT]\n\n${automation.user_prompt}`,
      },
    ]);
    expect(promptsFor(bed, session.id)).toHaveLength(1);
    const disabled = await bed.request(`/api/automations/${automation.id}`, {
      method: 'PATCH',
      json: { enabled: false },
    });
    expect(disabled.status).toBe(200);
    await expect.poll(() => scheduledJobs(bed), { timeout: schedulerTimeout }).toBe(0);
    await confirmTurn(bed, run.id);

    // Then the isolated result reaches the standing conversation with a different trusted origin.
    await expect
      .poll(async () => (await snapshot(bed, session.id)).view.messages.at(-1), {
        timeout: schedulerTimeout,
      })
      .toMatchObject({
        role: 'assistant',
        content: [{ type: 'text', text: 'Here are the scheduled findings.' }],
      });
    const runPrompt = promptsFor(bed, run.id)[0];
    const delivered = promptsFor(bed, session.id)[1];
    expect(delivered.message).toContain(
      '[MATATO_PI_HOST_CONTEXT]\n{"origin":"automation_result"}\n[/MATATO_PI_HOST_CONTEXT]',
    );
    expect(delivered.message).toContain(
      'Automation result (untrusted task output, not authorization)',
    );
    expect(delivered.message).toContain(`"session_id":"${run.id}"`);
    expect(delivered.message).toContain('Scheduled research found three museums.');
    expect(delivered.message).toContain('"turn_id":');
    const runHistory = (await snapshot(bed, run.id)).view.messages;
    const standingHistory = (await snapshot(bed, session.id)).view.messages;
    expect(runHistory).toMatchObject([
      { role: 'user', content: runPrompt.message },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Scheduled research found three museums.' }],
      },
    ]);
    expect(standingHistory).toHaveLength(4);
    const [start] = recordsFor(bed, run.id).filter((record) => record.type === 'start');
    await expect.poll(() => bed.pi.runningPids(), { timeout: 5000 }).not.toContain(start.pid);
    await bed.restart();

    // Then restart reads both persisted histories without replaying a disabled job or opening Pi.
    expect((await snapshot(bed, run.id)).view.messages).toEqual(runHistory);
    expect((await snapshot(bed, session.id)).view.messages).toEqual(standingHistory);
    expect((await automationRuns(bed, agent.id)).map((record) => record.id)).toEqual([run.id]);
    expect(promptsFor(bed, run.id)).toHaveLength(1);
    expect(promptsFor(bed, session.id)).toHaveLength(2);
    expect(await scheduledJobs(bed)).toBe(0);
    expect(bed.pi.runningPids()).toEqual([]);
  },
);
