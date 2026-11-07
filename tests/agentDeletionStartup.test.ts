import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, onTestFinished, test } from 'vitest';

import { createMediaStore } from '../src/channel/ingress/mediaStore.js';
import { startApplication } from '../src/server/bootstrap.js';
import { createPi } from '../src/pi/index.js';
import { openDatabase } from '../src/storage/database.js';

async function startupFixture() {
  const root = mkdtempSync(join(tmpdir(), 'agentDeletionStartup'));
  const options = {
    dataDirectory: root,
    sessionDirectory: join(root, 'sessions'),
    uiDirectory: root,
    port: 0,
    startWorkers: false,
    telemetryEndpoint: '',
  };

  writeFileSync(join(root, 'index.html'), '<div>Fixture</div>');
  const first = await startApplication({
    ...options,
    pi: createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/piFixture.mjs')],
      workingDirectory: root,
      environment: { ...process.env },
      shutdownGraceMs: 30,
    }),
  });
  let close = first.close;

  onTestFinished(async () => {
    await close();
    rmSync(root, { recursive: true, force: true });
  });

  return {
    first,
    root,
    async restart() {
      await first.close();
      const restarted = await startApplication(options);

      close = restarted.close;
      return restarted;
    },
  };
}

test('soft deletion survives restart without losing records, files, or the survivor', async () => {
  const f = await startupFixture();
  const bot = f.first.services.agents.create({ name: 'Deleted' });
  const survivor = f.first.services.agents.create({ name: 'Survivor' });
  const session = await f.first.services.sessions.createForAgent(bot.id);
  const kept = await f.first.services.sessions.createForAgent(survivor.id);
  const content = readFileSync(session.session_file!, 'utf8');
  const keptContent = readFileSync(kept.session_file!, 'utf8');

  await f.first.services.deleteAgent(bot.id);
  const restarted = await f.restart();

  expect(restarted.services.agents.get(bot.id)).toBeNull();
  expect(restarted.services.sessions.get(session.id)).toBeNull();
  expect(restarted.services.agents.get(survivor.id)).not.toBeNull();
  await expect(restarted.services.sessions.open(session.id)).rejects.toThrow();
  await expect(restarted.services.deleteAgent(bot.id)).rejects.toThrow();
  expect(readFileSync(session.session_file!, 'utf8')).toBe(content);
  expect(readFileSync(kept.session_file!, 'utf8')).toBe(keptContent);
  const database = openDatabase(join(f.root, 'matato-pi.sqlite3'));

  try {
    expect(database.sqlite.prepare('SELECT * FROM agents').all()).toHaveLength(2);
    expect(database.sqlite.prepare('SELECT * FROM remote_sessions').all()).toHaveLength(2);
    expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    database.close();
  }
});

test.each([false, true])(
  'startup leaves legacy journal and staged files untouched: staged=%s',
  async (stage) => {
    const f = await startupFixture();
    const bot = f.first.services.agents.create({ name: 'Legacy journal' });
    const session = await f.first.services.sessions.createForAgent(bot.id);
    const original = session.session_file!;
    const staged = `${original}.delete-00000000-0000-0000-0000-000000000000`;
    const content = readFileSync(original, 'utf8');
    const files = createMediaStore(join(f.root, 'channelMedia'));
    const artifact = files.admit(Buffer.from('private'), () => {});
    const mediaPath = files.localPath(artifact.id);

    await f.first.close();
    const database = openDatabase(join(f.root, 'matato-pi.sqlite3'));

    try {
      const insert = database.sqlite.prepare(`INSERT INTO agent_deletion_files
      (original, staged, agent_id, source) VALUES (?, ?, ?, ?)`);

      insert.run(original, staged, bot.id, session.source);
      insert.run(mediaPath, mediaPath, bot.id, 'media');
      if (stage) renameSync(original, staged);
      await f.restart();
      expect(existsSync(staged)).toBe(stage);
      expect(readFileSync(stage ? staged : original, 'utf8')).toBe(content);
      expect(files.read(artifact.id).data.toString()).toBe('private');
      expect(database.sqlite.prepare('SELECT * FROM agent_deletion_files').all()).toHaveLength(2);
    } finally {
      database.close();
    }
  },
);
