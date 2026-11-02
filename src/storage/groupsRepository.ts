import type {
  Group,
  GroupJob,
  GroupMessage,
  GroupRequest,
  GroupsRepository,
  StoredGroupJob,
} from '../domain/groups/index.js';

import type { AppDatabase } from './database.js';

type GroupRow = Omit<Group, 'members'>;
type RequestRow = Omit<GroupRequest, 'recipient_ids'> & { recipient_ids: string };

/** Persist group timelines and recipient jobs in immediate SQLite transactions. */
export function createGroupsRepository({ sqlite }: AppDatabase): GroupsRepository {
  return {
    transaction: (operation) => sqlite.transaction(operation).immediate(),
    ...groupRecords(sqlite),
    ...timelineRecords(sqlite),
    ...jobRecords(sqlite),
  };
}

function groupRecords(
  sqlite: AppDatabase['sqlite'],
): Pick<GroupsRepository, 'list' | 'get' | 'insert' | 'archive'> {
  const findGroup = sqlite.prepare<[string], GroupRow>('SELECT * FROM groups WHERE id = ?');
  const members = sqlite.prepare<[string], Group['members'][number]>(`
    SELECT a.id AS agent_id, a.name, a.archived_at FROM group_members m
    JOIN agents a ON a.id = m.agent_id WHERE m.group_id = ? ORDER BY m.position
  `);
  const groupRecord = (row: GroupRow): Group => ({ ...row, members: members.all(row.id) });

  return {
    list: () =>
      sqlite
        .prepare<Array<never>, GroupRow>('SELECT * FROM groups ORDER BY inserted_at, id')
        .all()
        .map(groupRecord),
    get(id) {
      const row = findGroup.get(id);

      return row ? groupRecord(row) : null;
    },
    insert(group, agentIds) {
      sqlite
        .prepare<GroupRow>(`
        INSERT INTO groups (id,name,archived_at,inserted_at,updated_at)
        VALUES (@id,@name,@archived_at,@inserted_at,@updated_at)
      `)
        .run(group);

      const insert = sqlite.prepare<[string, number, number]>(
        'INSERT INTO group_members (group_id,agent_id,position) VALUES (?,?,?)',
      );

      agentIds.forEach((agentId, position) => insert.run(group.id, agentId, position));
    },
    archive(id, archivedAt, now) {
      sqlite
        .prepare<[string | null, string, string]>(
          'UPDATE groups SET archived_at=?,updated_at=? WHERE id=?',
        )
        .run(archivedAt, now, id);
    },
  };
}

function timelineRecords(
  sqlite: AppDatabase['sqlite'],
): Pick<
  GroupsRepository,
  'messages' | 'message' | 'context' | 'insertMessage' | 'request' | 'insertRequest'
> {
  const findMessage = sqlite.prepare<[string], GroupMessage>(
    'SELECT * FROM group_messages WHERE id = ?',
  );
  const insertMessage = sqlite.prepare<Omit<GroupMessage, 'sequence'>>(`
    INSERT INTO group_messages (id,group_id,sequence,role,agent_id,author_name,text,reply_to_id,inserted_at)
    VALUES (@id,@group_id,(SELECT COALESCE(MAX(sequence),0)+1 FROM group_messages WHERE group_id=@group_id),
      @role,@agent_id,@author_name,@text,@reply_to_id,@inserted_at)
  `);

  return {
    messages: (id) =>
      sqlite
        .prepare<[string], GroupMessage>(
          'SELECT * FROM group_messages WHERE group_id = ? ORDER BY sequence',
        )
        .all(id),
    message: (id) => findMessage.get(id) ?? null,
    context(id, messageId, limit) {
      // Include earlier replies and earlier recipients of this request, never later human sends.
      return sqlite
        .prepare<[string, string, string, string, number], GroupMessage>(`
        SELECT m.* FROM group_messages m
        LEFT JOIN group_messages source ON source.id = m.reply_to_id
        WHERE m.group_id = ? AND m.id != ? AND (
          m.sequence < (SELECT sequence FROM group_messages WHERE id = ?) OR
          source.sequence <= (SELECT sequence FROM group_messages WHERE id = ?)
        ) ORDER BY m.sequence DESC LIMIT ?
      `)
        .all(id, messageId, messageId, messageId, limit)
        .reverse();
    },
    insertMessage(message) {
      insertMessage.run(message);
      sqlite
        .prepare<[string, string]>('UPDATE groups SET updated_at=? WHERE id=?')
        .run(message.inserted_at, message.group_id);

      return findMessage.get(message.id)!;
    },
    request(groupId, key) {
      const row = sqlite
        .prepare<[string, string], RequestRow>(
          'SELECT * FROM group_requests WHERE group_id=? AND request_key=?',
        )
        .get(groupId, key);

      return row ? { ...row, recipient_ids: JSON.parse(row.recipient_ids) as Array<number> } : null;
    },
    insertRequest(request) {
      sqlite
        .prepare<RequestRow>(`
        INSERT INTO group_requests (group_id,request_key,message_id,message,recipient_ids)
        VALUES (@group_id,@request_key,@message_id,@message,@recipient_ids)
      `)
        .run({ ...request, recipient_ids: JSON.stringify(request.recipient_ids) });
    },
  };
}

function jobRecords(
  sqlite: AppDatabase['sqlite'],
): Pick<GroupsRepository, 'jobs' | 'publicJobs' | 'nextJob' | 'insertJob' | 'updateJob'> {
  const findJob = sqlite.prepare<[string], StoredGroupJob>('SELECT * FROM group_jobs WHERE id = ?');
  const writeJob = sqlite.prepare<StoredGroupJob>(`
    UPDATE group_jobs SET status=@status,error=@error,turn_id=@turn_id,
      session_id=@session_id,prepared_input=@prepared_input WHERE id=@id
  `);

  return {
    jobs: (id) =>
      sqlite
        .prepare<[string], StoredGroupJob>(
          'SELECT * FROM group_jobs WHERE group_id=? ORDER BY position',
        )
        .all(id),
    publicJobs: (id) =>
      sqlite
        .prepare<[string], GroupJob>(`
        SELECT id,message_id,agent_id,agent_name,turn_id,status,error
        FROM group_jobs WHERE group_id=? ORDER BY position
      `)
        .all(id),
    nextJob: (id) =>
      sqlite
        .prepare<[string], StoredGroupJob>(`
      SELECT * FROM group_jobs WHERE group_id=?
      AND status IN ('queued','running','waiting','uncertain') ORDER BY position LIMIT 1
    `)
        .get(id) ?? null,
    insertJob(job) {
      sqlite
        .prepare<Omit<StoredGroupJob, 'position'>>(`
        INSERT INTO group_jobs (id,group_id,position,message_id,agent_id,agent_name,turn_id,status,error,session_id,prepared_input)
        VALUES (@id,@group_id,(SELECT COALESCE(MAX(position),0)+1 FROM group_jobs WHERE group_id=@group_id),
          @message_id,@agent_id,@agent_name,@turn_id,@status,@error,@session_id,@prepared_input)
      `)
        .run(job);
    },
    updateJob(id, changes) {
      const current = findJob.get(id);

      if (!current) throw new Error('Group job not found');

      writeJob.run({ ...current, ...changes });
    },
  };
}
