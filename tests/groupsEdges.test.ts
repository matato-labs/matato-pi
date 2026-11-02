import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { openDatabase } from '../src/storage/database.js';
import { createGroupsRepository } from '../src/storage/groupsRepository.js';
import { groupsFixture } from './groupsFixture.js';

it('resumes prepared work without rebuilding input when no submission happened before restart', async () => {
  const c = groupsFixture();

  try {
    c.groups.send(c.group.id, {
      request_key: 'prepared',
      message: 'Original',
      recipient_ids: [c.first.id],
    });
    const job = c.repository.jobs(c.group.id)[0]!;
    const session = await c.sessions.createForAgent(c.first.id);

    c.repository.updateJob(job.id, {
      status: 'running',
      session_id: session.id,
      prepared_input: 'Persisted exact input',
    });
    const groups = await c.restart();

    groups.start();
    await c.waitForJobs(['completed']);
    expect(c.sessions.turns()[0]?.input.message).toBe('Persisted exact input');
    expect(groups.get(c.group.id).messages.map((message) => message.text)).toEqual([
      'Original',
      'Reply: Persisted exact input',
    ]);
    expect(c.errors).toEqual([]);
  } finally {
    await c.close();
  }
});

it('recovers a completed turn through a fresh SQLite connection and publishes its reply once', async () => {
  const c = groupsFixture({ scanIntervalMs: 60_000 });
  const reopened = openDatabase(join(c.root, 'data.sqlite'));

  try {
    c.groups.send(c.group.id, {
      request_key: 'durable',
      message: 'Stored result',
      recipient_ids: [c.first.id],
    });
    c.groups.start();
    await c.waitForJobs(['running']);
    const job = c.repository.jobs(c.group.id)[0]!;

    await c.sessions.waitTurn(job.turn_id!, { signal: AbortSignal.timeout(5000) });
    await c.groups.stop();
    expect(c.repository.jobs(c.group.id)[0]?.status).toBe('running');

    let groups = await c.restart({
      repository: createGroupsRepository(reopened),
      scanIntervalMs: 5,
    });

    groups.start();
    await c.waitForJobs(['completed']);
    groups = await c.restart({ repository: createGroupsRepository(reopened), scanIntervalMs: 5 });
    groups.start();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(groups.get(c.group.id).messages.map((message) => message.text)).toEqual([
      'Stored result',
      'Reply: Stored result',
    ]);
    expect(c.sessions.turns()).toHaveLength(1);
  } finally {
    await c.groups.stop();
    reopened.close();
    await c.close();
  }
});

it('tracks waiting turns, then preserves failed and cancelled job states without blocking later work', async () => {
  const c = groupsFixture();

  try {
    c.groups.send(c.group.id, {
      request_key: 'states',
      message: 'hold',
      recipient_ids: [c.first.id, c.second.id],
    });
    c.groups.send(c.group.id, {
      request_key: 'success',
      message: 'Done',
      recipient_ids: [c.second.id],
    });
    c.groups.start();
    await c.waitForJobs(['running', 'queued', 'queued']);
    const first = c.repository.jobs(c.group.id)[0]!;

    await vi.waitFor(() => expect(c.sessions.getTurn(first.turn_id!)?.status).toBe('running'));
    c.sessionRepository.changeTurn(first.turn_id!, { status: 'waiting' });
    await c.waitForJobs(['waiting', 'queued', 'queued']);
    c.sessionRepository.changeTurn(first.turn_id!, {
      status: 'failed',
      error: 'Explicit execution failure',
    });
    await c.waitForJobs(['failed', 'running', 'queued']);
    const second = c.repository.jobs(c.group.id)[1]!;

    await c.sessions.cancelTurn(second.turn_id!);
    await c.waitForJobs(['failed', 'cancelled', 'completed']);
    expect(c.groups.get(c.group.id).jobs[0]?.error).toBe('Explicit execution failure');
    expect(
      c.groups
        .get(c.group.id)
        .messages.filter((message) => message.role === 'agent')
        .map((message) => message.text),
    ).toEqual(['Reply: Done']);
  } finally {
    await c.close();
  }
});

it('bounds JSON-escaped context without dropping or changing the explicit human message', async () => {
  const c = groupsFixture();

  try {
    for (let index = 0; index < 30; index++) {
      c.groups.send(c.group.id, {
        request_key: `prior-${index}`,
        message: `History ${index} ${'x'.repeat(3000)}`,
        recipient_ids: [c.first.id],
      });
    }
    c.repository
      .jobs(c.group.id)
      .forEach((job) => c.repository.updateJob(job.id, { status: 'completed' }));
    const text = '\u0001'.repeat(15_999) + '!';

    c.groups.send(c.group.id, {
      request_key: 'escaped',
      message: text,
      recipient_ids: [c.first.id],
    });
    c.groups.start();
    await vi.waitFor(() => expect(c.repository.jobs(c.group.id).at(-1)?.status).toBe('completed'), {
      timeout: 5000,
    });
    const job = c.repository.jobs(c.group.id).at(-1)!;

    expect(Buffer.byteLength(job.prepared_input!, 'utf8')).toBeLessThan(100_000);
    expect(job.prepared_input).toContain(JSON.stringify(text));
    expect(c.groups.get(c.group.id).messages.at(-1)?.text).toBe(`Reply: ${text}`);
    expect(c.errors).toEqual([]);
  } finally {
    await c.close();
  }
});
