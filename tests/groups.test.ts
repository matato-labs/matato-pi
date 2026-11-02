import { expect, it } from 'vitest';

import { GroupsError } from '../src/domain/groups/index.js';
import { groupsFixture } from './groupsFixture.js';

it('creates fixed groups with active numeric members and retains history on archive/restore', async () => {
  const c = groupsFixture();

  try {
    expect(c.groups.list()).toEqual([c.group]);
    expect(c.groups.get(c.group.id)).toEqual({ group: c.group, messages: [], jobs: [] });
    expect(c.group.members.map((member) => member.agent_id)).toEqual([c.first.id, c.second.id]);
    expect(() => c.groups.create({ name: 'One', agent_ids: [c.first.id] })).toThrow(GroupsError);
    expect(() =>
      c.groups.create({ name: 'Duplicates', agent_ids: [c.first.id, c.first.id] }),
    ).toThrow('Duplicate');
    expect(() => c.groups.create({ name: '', agent_ids: [c.first.id, c.second.id] })).toThrow(
      GroupsError,
    );
    expect(() => c.groups.create({ name: 'Wrong ID', agent_ids: [1.5, c.second.id] })).toThrow(
      'integers',
    );
    expect(() => c.groups.create({ name: 'Missing', agent_ids: [9999, c.second.id] })).toThrow(
      'missing',
    );
    expect(() => c.groups.get('missing')).toThrow(expect.objectContaining({ statusCode: 404 }));

    c.groups.send(c.group.id, {
      request_key: 'first',
      message: 'Hello',
      recipient_ids: [c.first.id],
    });
    expect(c.groups.archive(c.group.id, true).archived_at).not.toBeNull();
    expect(c.groups.get(c.group.id).messages).toHaveLength(1);
    expect(c.groups.archive(c.group.id, false).archived_at).toBeNull();

    c.agents.archive(c.second.id);
    expect(c.groups.get(c.group.id).group.members[1]?.archived_at).not.toBeNull();
    expect(() =>
      c.groups.create({ name: 'Archived member', agent_ids: [c.first.id, c.second.id] }),
    ).toThrow('archived');
  } finally {
    await c.close();
  }
});

it('validates explicit recipients and retries before checking group or member archive state', async () => {
  const c = groupsFixture();

  try {
    const other = c.agents.create({ name: 'Not a member' });
    const input = {
      request_key: 'stable',
      message: 'Original',
      recipient_ids: [c.first.id, c.second.id],
    };

    for (const recipientIds of [
      [],
      [c.first.id, c.first.id],
      [other.id],
      [9999],
      [0],
      [1.5],
      ['1'],
    ]) {
      expect(() =>
        c.groups.send(c.group.id, {
          ...input,
          recipient_ids: recipientIds as Array<number>,
        }),
      ).toThrow(GroupsError);
    }

    expect(c.groups.get(c.group.id).messages).toEqual([]);
    const sent = c.groups.send(c.group.id, input);

    expect(c.groups.send(c.group.id, input)).toEqual(sent);
    c.groups.archive(c.group.id, true);
    c.agents.archive(c.first.id);
    expect(c.groups.send(c.group.id, input)).toEqual(sent);
    expect(() => c.groups.send(c.group.id, { ...input, message: 'Changed' })).toThrow(
      expect.objectContaining({ statusCode: 409 }),
    );
    expect(() =>
      c.groups.send(c.group.id, { ...input, recipient_ids: [c.second.id, c.first.id] }),
    ).toThrow(expect.objectContaining({ statusCode: 409 }));
    expect(() => c.groups.send(c.group.id, { ...input, request_key: 'new' })).toThrow('archived');
    c.groups.archive(c.group.id, false);
    expect(() => c.groups.send(c.group.id, { ...input, request_key: 'new' })).toThrow('archived');
    expect(c.groups.get(c.group.id).messages).toHaveLength(1);
    expect(c.groups.get(c.group.id).jobs).toHaveLength(2);
  } finally {
    await c.close();
  }
});

it('rolls back the human message, request key, and all jobs when fanout storage fails', async () => {
  const c = groupsFixture();

  try {
    let inserts = 0;
    const groups = await c.restart({
      repository: {
        ...c.repository,
        insertJob(job) {
          if (++inserts === 2) throw new Error('Disk failure');
          c.repository.insertJob(job);
        },
      },
    });
    const input = {
      request_key: 'atomic',
      message: 'Hello',
      recipient_ids: [c.first.id, c.second.id],
    };

    expect(() => groups.send(c.group.id, input)).toThrow('Disk failure');
    expect(groups.get(c.group.id).messages).toEqual([]);
    expect(groups.get(c.group.id).jobs).toEqual([]);
    expect(c.repository.request(c.group.id, input.request_key)).toBeNull();

    const restored = await c.restart();

    restored.send(c.group.id, input);
    expect(restored.get(c.group.id).messages.map((message) => message.sequence)).toEqual([1]);
    expect(restored.get(c.group.id).jobs).toHaveLength(2);
  } finally {
    await c.close();
  }
});

it('loads public job metadata without fetching stored execution prompts for snapshots', async () => {
  const c = groupsFixture();

  try {
    c.groups.send(c.group.id, {
      request_key: 'public',
      message: 'Hello',
      recipient_ids: [c.first.id],
    });
    const job = c.repository.jobs(c.group.id)[0]!;

    c.repository.updateJob(job.id, { prepared_input: 'PRIVATE EXECUTION CONTEXT'.repeat(5000) });
    const groups = await c.restart({
      repository: {
        ...c.repository,
        jobs: () => {
          throw new Error('Snapshots must not load internal job rows');
        },
      },
    });
    const snapshot = groups.get(c.group.id);

    expect(snapshot.jobs).toEqual([
      {
        id: job.id,
        message_id: job.message_id,
        agent_id: job.agent_id,
        agent_name: job.agent_name,
        turn_id: null,
        status: 'queued',
        error: null,
      },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE EXECUTION CONTEXT');
  } finally {
    await c.close();
  }
});

it('returns the complete timeline while bounding only untrusted prompt history', async () => {
  const c = groupsFixture();

  try {
    for (let index = 0; index < 45; index++)
      c.groups.send(c.group.id, {
        request_key: `history-${index}`,
        message: `History ${index}`,
        recipient_ids: [c.first.id],
      });

    const snapshot = c.groups.get(c.group.id);

    expect(snapshot.messages).toHaveLength(45);
    expect(snapshot.jobs).toHaveLength(45);
    expect(snapshot.messages.map((message) => message.sequence)).toEqual(
      Array.from({ length: 45 }, (_, index) => index + 1),
    );
    expect(
      c.repository
        .context(c.group.id, snapshot.messages[40]!.id, 30)
        .map((message) => message.text),
    ).toEqual(Array.from({ length: 30 }, (_, index) => `History ${index + 10}`));
    expect(Object.keys(snapshot.jobs[0]!)).not.toContain('prepared_input');
    expect(Object.keys(snapshot.jobs[0]!)).not.toContain('session_id');
  } finally {
    await c.close();
  }
});
