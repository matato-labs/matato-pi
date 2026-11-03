import { expect, it, vi } from 'vitest';

import { TurnAdmissionRejectedError } from '../src/domain/sessions/index.js';
import { groupsFixture } from './groupsFixture.js';

it('recovers queued work and reconnects a submitted turn after a crash before turn ID persistence', async () => {
  const c = groupsFixture();

  try {
    const input = {
      request_key: 'retry',
      message: 'hold',
      recipient_ids: [c.first.id, c.second.id],
    };
    const sent = c.groups.send(c.group.id, input);
    let groups = await c.restart();

    expect(groups.send(c.group.id, input)).toEqual(sent);
    groups.start();
    await c.waitForJobs(['running', 'queued']);
    const before = c.repository.jobs(c.group.id)[0]!;

    await groups.stop();
    c.repository.updateJob(before.id, { turn_id: null });
    groups.send(c.group.id, {
      request_key: 'later',
      message: 'Later',
      recipient_ids: [c.second.id],
    });
    c.agents.update(c.first.id, { name: 'Renamed after submission' });
    groups = await c.restart();
    groups.start();
    await vi.waitFor(() => expect(c.repository.jobs(c.group.id)[0]?.turn_id).toBe(before.turn_id));

    expect(c.repository.jobs(c.group.id)[0]?.prepared_input).toBe(before.prepared_input);
    expect(c.sessions.turns()).toHaveLength(1);
    await vi.waitFor(() => expect(c.sessions.getTurn(before.turn_id!)?.status).toBe('running'));
    await c.sessions.command(before.session_id!, { type: 'steer', message: 'finish' });
    await c.waitForJobs(['completed', 'running', 'queued']);
    const next = c.repository.jobs(c.group.id)[1]!;

    await vi.waitFor(() => expect(c.sessions.getTurn(next.turn_id!)?.status).toBe('running'));
    await c.sessions.command(next.session_id!, { type: 'steer', message: 'finish' });
    await c.waitForJobs(['completed', 'completed', 'completed']);
    await groups.stop();
    groups = await c.restart();
    groups.start();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(c.sessions.turns()).toHaveLength(3);
    expect(groups.get(c.group.id).messages.filter((row) => row.role === 'agent')).toHaveLength(3);
    expect(groups.get(c.group.id).messages[2]?.author_name).toBe('First');
    expect(c.errors).toEqual([]);
  } finally {
    await c.close();
  }
});

it('blocks the group on uncertain execution across restarts without automatic replay', async () => {
  const c = groupsFixture();

  try {
    c.groups.send(c.group.id, {
      request_key: 'uncertain',
      message: 'hold',
      recipient_ids: [c.first.id, c.second.id],
    });
    c.groups.start();
    await c.waitForJobs(['running', 'queued']);
    await c.groups.stop();
    const job = c.repository.jobs(c.group.id)[0]!;

    await vi.waitFor(() => expect(c.sessions.getTurn(job.turn_id!)?.status).toBe('running'));
    c.sessionRepository.changeTurn(job.turn_id!, {
      status: 'uncertain',
      error: 'Transport lost acknowledgement',
    });
    let groups = await c.restart();

    groups.start();
    await c.waitForJobs(['uncertain', 'queued']);
    groups = await c.restart();
    groups.start();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(c.sessions.turns()).toHaveLength(1);
    expect(groups.get(c.group.id).jobs[0]?.error).toContain('Transport');
    expect(groups.get(c.group.id).messages).toHaveLength(1);
    expect(c.errors).toEqual([]);
  } finally {
    await c.close();
  }
});

it('never replays uncertain submissions and reconciles only the matching terminal result', async () => {
  const c = groupsFixture();

  try {
    let attempts = 0;
    let groups = await c.restart({
      sessions: {
        ...c.sessions,
        submitTurn(id, key, kind, input) {
          attempts++;
          c.sessions.submitTurn(id, key, kind, input);
          throw new Error('Lost return value after durable acceptance');
        },
      },
    });

    groups.send(c.group.id, {
      request_key: 'accepted',
      message: 'hold',
      recipient_ids: [c.first.id, c.second.id],
    });
    groups.start();
    await c.waitForJobs(['uncertain', 'queued']);
    expect(attempts).toBe(1);
    expect(c.errors.map((error) => error.message)).toEqual([
      'Lost return value after durable acceptance',
    ]);
    groups = await c.restart();
    groups.start();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(c.sessions.turns()).toHaveLength(1);
    expect(groups.get(c.group.id).messages).toHaveLength(1);
    expect(groups.get(c.group.id).jobs.map((job) => job.status)).toEqual(['uncertain', 'queued']);

    const accepted = c.sessions.turns()[0]!;

    await vi.waitFor(() => expect(c.sessions.getTurn(accepted.id)?.status).toBe('running'));
    await c.sessions.command(accepted.session_id, { type: 'steer', message: 'finish' });
    await c.waitForJobs(['completed', 'running']);
    expect(groups.get(c.group.id).jobs[0]?.turn_id).toBe(accepted.id);
    expect(
      c.sessions.turns().filter((turn) => turn.source_key === accepted.source_key),
    ).toHaveLength(1);
    expect(groups.get(c.group.id).messages.map((row) => row.text)).toEqual(['hold', 'Reply: hold']);
  } finally {
    await c.close();
  }
});

it.each(['untyped rejection', 'lookup failure', 'earlier acceptance'])(
  'keeps %s uncertain rather than treating absence alone as rejection',
  async (scenario) => {
    const c = groupsFixture();

    try {
      let attempts = 0;
      let groups = await c.restart({
        sessions: {
          ...c.sessions,
          bySource(key) {
            if (scenario === 'lookup failure' && attempts > 0)
              throw new Error('Source lookup unavailable');

            return c.sessions.bySource(key);
          },
          submitTurn(id, key, kind, input) {
            attempts++;
            if (scenario === 'untyped rejection') throw new Error('Unknown admission outcome');
            if (scenario === 'earlier acceptance') c.sessions.submitTurn(id, key, kind, input);

            throw new TurnAdmissionRejectedError('Pre-enqueue rejection');
          },
        },
      });

      groups.send(c.group.id, {
        request_key: 'unsafe-rejection',
        message: 'hold',
        recipient_ids: [c.first.id, c.second.id],
      });
      groups.start();
      await c.waitForJobs(['uncertain', 'queued']);
      expect(attempts).toBe(1);
      expect(c.repository.jobs(c.group.id)[0]?.turn_id).toBeNull();
      expect(c.sessions.turns()).toHaveLength(scenario === 'earlier acceptance' ? 1 : 0);
      if (scenario === 'lookup failure')
        expect(c.errors.map((error) => error.message)).toContain('Source lookup unavailable');

      groups = await c.restart();
      groups.start();
      await new Promise((resolve) => setTimeout(resolve, 30));
      await c.waitForJobs(['uncertain', 'queued']);
      expect(c.sessions.turns()).toHaveLength(scenario === 'earlier acceptance' ? 1 : 0);
      expect(groups.get(c.group.id).messages).toHaveLength(1);
      expect(attempts).toBe(1);
    } finally {
      await c.close();
    }
  },
);

it('unblocks an uncertain group job after a confirmed operator stop without replay', async () => {
  const c = groupsFixture();

  try {
    c.groups.send(c.group.id, {
      request_key: 'operator-stop',
      message: 'hold',
      recipient_ids: [c.first.id, c.second.id],
    });
    c.groups.start();
    await c.waitForJobs(['running', 'queued']);
    const first = c.repository.jobs(c.group.id)[0]!;

    await vi.waitFor(() => expect(c.sessions.getTurn(first.turn_id!)?.status).toBe('running'));
    c.sessionRepository.changeTurn(first.turn_id!, {
      status: 'uncertain',
      error: 'Lost acknowledgement',
    });
    await c.waitForJobs(['uncertain', 'queued']);
    await c.sessions.stop(first.session_id!);
    await c.waitForJobs(['cancelled', 'running']);

    expect(c.sessions.turns().filter((turn) => turn.id === first.turn_id)).toHaveLength(1);
    const second = c.repository.jobs(c.group.id)[1]!;

    await vi.waitFor(() => expect(c.sessions.getTurn(second.turn_id!)?.status).toBe('running'));
    await c.sessions.command(second.session_id!, { type: 'steer', message: 'finish' });
    await c.waitForJobs(['cancelled', 'completed']);
    expect(c.groups.get(c.group.id).messages.map((row) => row.text)).toEqual([
      'hold',
      'Reply: hold',
    ]);
    expect(c.errors).toEqual([]);
  } finally {
    await c.close();
  }
});

it('refuses a conflicting source key rather than publishing another turn result', async () => {
  const c = groupsFixture();

  try {
    c.groups.send(c.group.id, {
      request_key: 'conflict',
      message: 'Hello',
      recipient_ids: [c.first.id, c.second.id],
    });
    const job = c.repository.jobs(c.group.id)[0]!;
    const session = await c.sessions.createForAgent(c.first.id);

    c.sessions.submitTurn(session.id, `group-job:${job.id}`, 'web', {
      message: 'PRIVATE CONFLICT',
    });
    c.groups.start();
    await c.waitForJobs(['uncertain', 'queued']);

    expect(c.groups.get(c.group.id).jobs[0]?.error).toContain('conflicts');
    expect(c.groups.get(c.group.id).messages.map((row) => row.text)).toEqual(['Hello']);
    expect(c.sessions.turns()).toHaveLength(1);
  } finally {
    await c.close();
  }
});
