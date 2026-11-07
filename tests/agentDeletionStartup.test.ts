import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, onTestFinished, test } from 'vitest';

import { createMediaStore } from '../src/channel/ingress/mediaStore.js';
import { startApplication } from '../src/server/bootstrap.js';
import { createPi } from '../src/pi/index.js';
import { openDatabase } from '../src/storage/database.js';

test.each(['before-stage', 'after-stage', 'after-commit'])(
  'runtime recovers the durable deletion journal at startup: %s',
  async (window) => {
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
    const bot = first.services.agents.create({ name: 'Interrupted deletion' });
    const survivor = first.services.agents.create({ name: 'Survivor' });
    const session = await first.services.sessions.createForAgent(bot.id);
    const kept = await first.services.sessions.createForAgent(survivor.id);
    const original = session.session_file!;
    const staged = `${original}.delete-00000000-0000-0000-0000-000000000000`;
    const content = readFileSync(original, 'utf8');
    const keptContent = readFileSync(kept.session_file!, 'utf8');
    const files = createMediaStore(join(root, 'channelMedia'));
    const artifact = files.admit(Buffer.from('private'), () => {});
    const mediaPath = files.localPath(artifact.id);

    await first.close();
    const database = openDatabase(join(root, 'matato-pi.sqlite3'));

    try {
      const insert = database.sqlite.prepare(`INSERT INTO agent_deletion_files
        (original, staged, agent_id, source) VALUES (?, ?, ?, ?)`);

      insert.run(original, staged, bot.id, session.source);
      insert.run(mediaPath, mediaPath, bot.id, 'media');
      if (window !== 'before-stage') renameSync(original, staged);
      if (window === 'after-commit') {
        database.sqlite.transaction(() => {
          database.sqlite.prepare('DELETE FROM remote_sessions WHERE agent_id = ?').run(bot.id);
          database.sqlite.prepare('DELETE FROM agents WHERE id = ?').run(bot.id);
        })();
      }
    } finally {
      database.close();
    }
    const restarted = await startApplication(options);

    close = restarted.close;
    expect(existsSync(staged)).toBe(false);
    if (window === 'after-commit') {
      expect(restarted.services.agents.get(bot.id)).toBeNull();
      expect(existsSync(original)).toBe(false);
      expect(existsSync(mediaPath)).toBe(false);
    } else {
      expect(restarted.services.agents.get(bot.id)).not.toBeNull();
      expect(readFileSync(original, 'utf8')).toBe(content);
      expect(files.read(artifact.id).data.toString()).toBe('private');
    }
    expect(readFileSync(kept.session_file!, 'utf8')).toBe(keptContent);
    const verification = openDatabase(join(root, 'matato-pi.sqlite3'));

    try {
      expect(verification.sqlite.prepare('SELECT * FROM agent_deletion_files').all()).toEqual([]);
      expect(verification.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      verification.close();
    }
  },
);
