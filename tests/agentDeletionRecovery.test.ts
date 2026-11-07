import * as fs from 'node:fs';
import { join } from 'node:path';

import { expect, test, vi } from 'vitest';

import { createMediaStore } from '../src/channel/ingress/mediaStore.js';
import { createAgentDeletionRepository } from '../src/storage/agentDeletionRepository.js';
import { openDatabase } from '../src/storage/database.js';
import { apiFixture } from './apiFixture.js';

vi.mock('node:fs', { spy: true });

const actualFs = await vi.importActual<typeof fs>('node:fs');

async function attachmentFixture() {
  const fixture = await apiFixture();
  const { services, root, channelRepository } = fixture;
  const owned = await services.channels.saveIntegration('discord', 'private-token', ['sender']);
  const kept = await services.channels.saveIntegration('telegram', 'keep-token', ['sender']);
  const files = createMediaStore(join(root, 'media'));
  const privateFile = files.admit(Buffer.from('private attachment'), () => {});
  const sharedFile = files.admit(Buffer.from('shared attachment'), () => {});
  const insertEvent = (connection: typeof owned, artifacts: Record<string, boolean>) =>
    channelRepository.insertEvent({
      connection_id: connection.id,
      binding_id: null,
      event_key: 'attachment',
      connection_epoch: connection.epoch,
      binding_epoch: null,
      payload: {
        event_key: 'attachment',
        kind: 'message',
        actor_key: 'sender',
        channel_key: 'room',
        text: '',
      },
      prepared_input: null,
      media_artifacts: artifacts,
      state: 'completed',
      turn_id: null,
      admission_session_id: null,
      interaction_ack_state: null,
      error: null,
    });

  const event = insertEvent(owned, { [privateFile.id]: true, [sharedFile.id]: true });
  const keptEvent = insertEvent(kept, { [sharedFile.id]: true });

  return { ...fixture, owned, kept, files, privateFile, sharedFile, event, keptEvent };
}

test('deletion removes private media and credential but preserves shared media and unrelated secrets', async () => {
  const f = await attachmentFixture();
  const privatePath = f.files.localPath(f.privateFile.id);
  const response = await f.app.inject({
    method: 'DELETE',
    url: `/api/ui/agents/${f.owned.agent_id}`,
  });

  expect(response.statusCode, response.body).toBe(204);
  expect(fs.existsSync(privatePath)).toBe(false);
  expect(() => f.services.settings.fetchSecret(f.owned.secret_ref)).toThrow('not_found');
  expect(f.services.settings.fetchSecret(f.kept.secret_ref)).toBe('keep-token');
  expect(f.files.read(f.sharedFile.id).data.toString()).toBe('shared attachment');
  expect(f.channelRepository.getEvent(f.event.id)).toBeUndefined();
  expect(f.channelRepository.getEvent(f.keptEvent.id)).toBeDefined();
  expect(f.database.sqlite.prepare('SELECT * FROM agent_deletion_files').all()).toEqual([]);
});

test('a credential shared by a remaining connection survives until its last owner is deleted', async () => {
  const f = await attachmentFixture();

  f.database.sqlite
    .prepare('UPDATE channel_connections SET secret_ref = ? WHERE id = ?')
    .run(f.owned.secret_ref, f.kept.id);
  await f.services.deleteAgent(f.owned.agent_id!);
  expect(f.services.settings.fetchSecret(f.owned.secret_ref)).toBe('private-token');
  await f.services.deleteAgent(f.kept.agent_id!);
  expect(() => f.services.settings.fetchSecret(f.owned.secret_ref)).toThrow('not_found');
});

test.each(['retry', 'restart'])(
  '%s completes durable transcript and media cleanup after ordinary unlink failure',
  async (mode) => {
    const f = await attachmentFixture();
    const session = await f.services.sessions.createForAgent(f.owned.agent_id!);
    const privatePath = f.files.localPath(f.privateFile.id);
    const content = fs.readFileSync(session.session_file!, 'utf8');
    const unlink = vi.mocked(fs.unlinkSync).mockImplementationOnce(() => {
      throw new Error('EACCES');
    });
    const response = await f.app.inject({
      method: 'DELETE',
      url: `/api/ui/agents/${f.owned.agent_id}`,
    });

    unlink.mockRestore();
    expect(response.statusCode).toBe(500);
    expect(f.services.agents.get(f.owned.agent_id!)).toBeNull();
    const journal = f.database.sqlite
      .prepare<[], { original: string; staged: string; source: string; agent_id: number }>(
        'SELECT * FROM agent_deletion_files',
      )
      .all();

    expect(journal).toHaveLength(2);
    expect(journal).toContainEqual({
      original: privatePath,
      staged: privatePath,
      source: 'media',
      agent_id: f.owned.agent_id,
    });
    const transcript = journal.find((file) => file.source !== 'media')!;

    expect(fs.readFileSync(transcript.staged, 'utf8')).toBe(content);
    if (mode === 'retry') {
      const retry = await f.app.inject({
        method: 'DELETE',
        url: `/api/ui/agents/${f.owned.agent_id}`,
      });

      expect(retry.statusCode, retry.body).toBe(204);
    } else {
      const reopened = openDatabase(join(f.root, 'data.sqlite'));

      try {
        createAgentDeletionRepository(reopened, f.transcripts, {
          root: join(f.root, 'media'),
          ...f.files,
        }).recover();
      } finally {
        reopened.close();
      }
    }
    expect(fs.existsSync(transcript.staged)).toBe(false);
    expect(fs.existsSync(privatePath)).toBe(false);
    expect(f.files.read(f.sharedFile.id).data.toString()).toBe('shared attachment');
    expect(f.database.sqlite.prepare('SELECT * FROM agent_deletion_files').all()).toEqual([]);
  },
);

test('media unlink failure retains its journal after transcript cleanup and DELETE retries it', async () => {
  const f = await attachmentFixture();
  const session = await f.services.sessions.createForAgent(f.owned.agent_id!);
  const unlink = actualFs.unlinkSync;
  const privatePath = f.files.localPath(f.privateFile.id);
  const spy = vi.mocked(fs.unlinkSync).mockImplementation((path) => {
    if (path === privatePath) throw new Error('EACCES media');
    unlink(path);
  });
  const response = await f.app.inject({
    method: 'DELETE',
    url: `/api/ui/agents/${f.owned.agent_id}`,
  });

  spy.mockRestore();
  expect(response.statusCode).toBe(500);
  expect(fs.existsSync(session.session_file!)).toBe(false);
  expect(fs.existsSync(privatePath)).toBe(true);
  expect(f.database.sqlite.prepare('SELECT source FROM agent_deletion_files').all()).toEqual([
    { source: 'media' },
  ]);
  expect(
    (await f.app.inject({ method: 'DELETE', url: `/api/ui/agents/${f.owned.agent_id}` }))
      .statusCode,
  ).toBe(204);
  expect(fs.existsSync(privatePath)).toBe(false);
});

test('journal exists before rename; failed precommit restore remains recoverable through a fresh connection', async () => {
  const f = await attachmentFixture();
  const session = await f.services.sessions.createForAgent(f.owned.agent_id!);
  const content = fs.readFileSync(session.session_file!, 'utf8');
  const rename = actualFs.renameSync;
  let staged = '';

  f.database.sqlite.exec(
    "CREATE TRIGGER block_delete BEFORE DELETE ON agents BEGIN SELECT RAISE(ABORT, 'blocked'); END",
  );
  const spy = vi.mocked(fs.renameSync).mockImplementation((from, to) => {
    if (String(from).includes('.delete-')) throw new Error('restore temporarily blocked');
    const journal = f.database.sqlite
      .prepare('SELECT * FROM agent_deletion_files WHERE original = ?')
      .get(String(from));

    expect(journal).toMatchObject({
      original: String(from),
      staged: String(to),
      agent_id: f.owned.agent_id,
      source: session.source,
    });
    staged = String(to);
    rename(from, to);
  });

  await expect(f.services.deleteAgent(f.owned.agent_id!)).rejects.toThrow(
    'restore temporarily blocked',
  );
  spy.mockRestore();
  expect(f.services.agents.get(f.owned.agent_id!)).not.toBeNull();
  expect(fs.existsSync(session.session_file!)).toBe(false);
  expect(fs.readFileSync(staged, 'utf8')).toBe(content);
  const reopened = openDatabase(join(f.root, 'data.sqlite'));

  try {
    createAgentDeletionRepository(reopened, f.transcripts, {
      root: join(f.root, 'media'),
      ...f.files,
    }).recover();
  } finally {
    reopened.close();
  }
  expect(fs.readFileSync(session.session_file!, 'utf8')).toBe(content);
  expect(fs.existsSync(staged)).toBe(false);
  expect(f.files.read(f.privateFile.id).data.toString()).toBe('private attachment');
  expect(f.services.settings.fetchSecret(f.owned.secret_ref)).toBe('private-token');
  expect(f.database.sqlite.prepare('SELECT * FROM agent_deletion_files').all()).toEqual([]);
});

test('a crash before the first rename leaves the original file available for recovery', async () => {
  const f = await apiFixture();
  const bot = f.services.agents.create({ name: 'Before rename' });
  const session = await f.services.sessions.createForAgent(bot.id);
  const original = session.session_file!;

  f.database.sqlite
    .prepare(`INSERT INTO agent_deletion_files (original, staged, agent_id, source)
    VALUES (?, ?, ?, 'bot')`)
    .run(original, `${original}.delete-00000000-0000-0000-0000-000000000000`, bot.id);
  expect(f.deletionRepository.recover()).toBe(1);
  expect(fs.existsSync(original)).toBe(true);
});
