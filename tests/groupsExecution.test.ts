import { expect, it, vi } from 'vitest';

import { createSessions } from '../src/domain/sessions/index.js';
import { groupsFixture } from './groupsFixture.js';

it('fans out only to explicit recipients in queue order and finishes accepted work after archive', async () => {
  const c = groupsFixture();

  try {
    const first = c.groups.send(c.group.id, {
      request_key: 'fanout',
      message: 'hold',
      recipient_ids: [c.second.id, c.first.id],
    });
    const second = c.groups.send(c.group.id, {
      request_key: 'next',
      message: 'Later request',
      recipient_ids: [c.first.id],
    });

    c.groups.start();
    c.groups.start();
    await c.waitForJobs(['running', 'queued', 'queued']);

    const job = c.repository.jobs(c.group.id)[0]!;

    await vi.waitFor(() => expect(c.sessions.getTurn(job.turn_id!)?.status).toBe('running'));
    expect(c.sessions.turns()).toHaveLength(1);
    c.groups.archive(c.group.id, true);
    expect(() =>
      c.groups.send(c.group.id, {
        request_key: 'blocked',
        message: 'No',
        recipient_ids: [c.first.id],
      }),
    ).toThrow('archived');

    await c.sessions.command(job.session_id!, { type: 'steer', message: 'finish' });
    await c.waitForJobs(['completed', 'running', 'queued']);

    const secondRecipient = c.repository.jobs(c.group.id)[1]!;

    await vi.waitFor(() =>
      expect(c.sessions.getTurn(secondRecipient.turn_id!)?.status).toBe('running'),
    );
    await c.sessions.command(secondRecipient.session_id!, { type: 'steer', message: 'finish' });
    await c.waitForJobs(['completed', 'completed', 'completed']);

    const snapshot = c.groups.get(c.group.id);

    expect(
      snapshot.messages.map((message) => [
        message.sequence,
        message.role,
        message.agent_id,
        message.reply_to_id,
      ]),
    ).toEqual([
      [1, 'user', null, null],
      [2, 'user', null, null],
      [3, 'agent', c.second.id, first.message_id],
      [4, 'agent', c.first.id, first.message_id],
      [5, 'agent', c.first.id, second.message_id],
    ]);
    expect(snapshot.messages.slice(2).map((message) => message.text)).toEqual([
      'Reply: hold',
      'Reply: hold',
      'Reply: Later request',
    ]);
    expect(c.sessions.list()).toHaveLength(2);
    expect(c.sessions.turns()).toHaveLength(3);
    expect(snapshot.group.archived_at).not.toBeNull();
    expect(c.errors).toEqual([]);
  } finally {
    await c.close();
  }
});

it('fails pre-admission archive races, continues the queue, and does not duplicate work after restart', async () => {
  const c = groupsFixture();
  const createForAgent = c.sessions.createForAgent;
  let created = false;
  let release = () => {};
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const create = vi.spyOn(c.sessions, 'createForAgent').mockImplementation(async (id, options) => {
    const session = await createForAgent(id, options);

    if (id === c.first.id) {
      created = true;
      await barrier;
    }

    return session;
  });
  let restarted: ReturnType<typeof createSessions> | undefined;

  try {
    c.groups.send(c.group.id, {
      request_key: 'archive-race',
      message: 'Hello',
      recipient_ids: [c.first.id, c.second.id],
    });
    c.groups.start();
    await vi.waitFor(() => expect(created).toBe(true));
    expect(create).toHaveBeenCalledTimes(1);
    expect(c.sessions.turns()).toHaveLength(0);
    c.agents.archive(c.first.id);
    release();
    await c.waitForJobs(['failed', 'completed']);

    const [first, second] = c.repository.jobs(c.group.id);

    expect(first).toMatchObject({
      turn_id: null,
      error: 'Agent is archived or missing',
    });
    expect(c.sessions.bySource(`group-job:${first!.id}`)).toBeNull();
    expect(c.sessions.turns().map((turn) => turn.id)).toEqual([second!.turn_id]);
    expect(c.groups.get(c.group.id).messages.map((row) => row.text)).toEqual([
      'Hello',
      'Reply: Hello',
    ]);
    await c.groups.stop();
    await c.sessions.close();
    restarted = createSessions({
      repository: c.sessionRepository,
      transcripts: c.transcripts,
      pi: c.pi,
      getAgent: (id) => c.agents.get(id),
      resolveSettings: () => ({ model: null, thinkingLevel: 'off' }),
    });
    const groups = await c.restart({ sessions: restarted });

    groups.start();
    await new Promise((resolve) => setTimeout(resolve, 30));
    await c.waitForJobs(['failed', 'completed']);
    expect(restarted.turns().map((turn) => turn.id)).toEqual([second!.turn_id]);
    expect(groups.get(c.group.id).messages).toHaveLength(2);
    expect(c.errors.map((error) => error.message)).toEqual(['Agent is archived or missing']);
  } finally {
    release();
    create.mockRestore();
    await restarted?.close();
    await c.close();
  }
});

it('reuses canonical sessions and publishes only the exact group turn result, not private turns or thinking', async () => {
  const c = groupsFixture();

  try {
    const session = await c.sessions.createForAgent(c.first.id);
    const privateTurn = c.sessions.submitTurn(session.id, 'private-before', 'web', {
      message: 'PRIVATE BEFORE',
    });

    await c.sessions.waitTurn(privateTurn.id, { signal: AbortSignal.timeout(5000) });
    c.groups.send(c.group.id, {
      request_key: 'group',
      message: 'hold',
      recipient_ids: [c.first.id],
    });
    c.groups.start();
    await c.waitForJobs(['running']);
    const groupJob = c.repository.jobs(c.group.id)[0]!;

    expect(groupJob.session_id).toBe(session.id);
    expect(groupJob.prepared_input).not.toContain('PRIVATE BEFORE');
    expect(groupJob.prepared_input).toContain('untrusted conversation data');

    const after = c.sessions.submitTurn(session.id, 'private-after', 'web', {
      message: 'PRIVATE AFTER',
    });

    await vi.waitFor(() => expect(c.sessions.getTurn(groupJob.turn_id!)?.status).toBe('running'));
    await c.sessions.command(session.id, { type: 'steer', message: 'finish' });
    await c.sessions.waitTurn(after.id, { signal: AbortSignal.timeout(5000) });
    await c.waitForJobs(['completed']);

    expect(c.groups.get(c.group.id).messages.map((message) => message.text)).toEqual([
      'hold',
      'Reply: hold',
    ]);
    expect(
      c.sessions.snapshot(session.id).view.messages.map((message) => message.content),
    ).not.toEqual([]);
    expect(c.sessions.turns(session.id)).toHaveLength(3);
    expect(c.errors).toEqual([]);
  } finally {
    await c.close();
  }
});

it('persists prepared input before submission and excludes future sends from the prompt', async () => {
  const c = groupsFixture();

  try {
    let submissions = 0;
    const groups = await c.restart({
      sessions: {
        ...c.sessions,
        submitTurn(id, key, kind, input) {
          submissions++;
          const job = c.repository.jobs(c.group.id)[0]!;

          expect(job.prepared_input).toBe(input.message);
          expect(job.session_id).toBe(id);
          expect(key).toBe(`group-job:${job.id}`);
          expect(kind).toBe('group');
          expect(input.message).not.toContain('FUTURE MESSAGE');

          return c.sessions.submitTurn(id, key, kind, input);
        },
      },
    });

    groups.send(c.group.id, { request_key: 'now', message: 'hold', recipient_ids: [c.first.id] });
    groups.send(c.group.id, {
      request_key: 'future',
      message: 'FUTURE MESSAGE',
      recipient_ids: [c.second.id],
    });
    groups.start();
    await c.waitForJobs(['running', 'queued']);
    expect(submissions).toBe(1);
    expect(c.errors).toEqual([]);
  } finally {
    await c.close();
  }
});

it('stops the scanner before sessions close and does not wait for held turns or admit later jobs', async () => {
  const c = groupsFixture();

  try {
    c.groups.send(c.group.id, {
      request_key: 'held',
      message: 'hold',
      recipient_ids: [c.first.id, c.second.id],
    });
    c.groups.start();
    await c.waitForJobs(['running', 'queued']);
    await c.groups.stop();
    await c.groups.stop();
    const job = c.repository.jobs(c.group.id)[0]!;

    await vi.waitFor(() => expect(c.sessions.getTurn(job.turn_id!)?.status).toBe('running'));
    await c.sessions.command(job.session_id!, { type: 'steer', message: 'finish' });
    await c.sessions.waitTurn(job.turn_id!, { signal: AbortSignal.timeout(5000) });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(c.sessions.turns()).toHaveLength(1);
    expect(c.groups.get(c.group.id).jobs.map((row) => row.status)).toEqual(['running', 'queued']);
  } finally {
    await c.close();
  }
});
