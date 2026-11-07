import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, onTestFinished, test } from 'vitest';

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
