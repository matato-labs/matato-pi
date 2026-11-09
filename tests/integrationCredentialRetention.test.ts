import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, onTestFinished, test } from 'vitest';

import type { Provider } from '../src/channel/connectionTypes.ts';
import { createPi } from '../src/pi/index.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';
import { startApplication } from '../src/server/bootstrap.ts';
import { createChannelsRepository } from '../src/storage/channelsRepository.ts';
import { openDatabase } from '../src/storage/database.ts';

async function applicationFixture() {
  const root = mkdtempSync(join(tmpdir(), 'integrationCredentialRetention'));
  const options = {
    dataDirectory: root,
    sessionDirectory: join(root, 'sessions'),
    uiDirectory: root,
    port: 0,
    startWorkers: false,
    telemetryEndpoint: '',
    secretStore: createSecretStoreFixture(),
    providers: {
      discord: { verify: async () => ({ id: 'discordBot' }) },
      telegram: { verify: async () => ({ id: 'telegramBot' }) },
    },
    pi: createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/piFixture.mjs')],
      workingDirectory: root,
      environment: { ...process.env },
      shutdownGraceMs: 30,
    }),
  };

  writeFileSync(join(root, 'index.html'), '<div>Fixture</div>');
  let application = await startApplication(options);
  const database = openDatabase(join(root, 'matato-pi.sqlite3'));

  onTestFinished(async () => {
    await application.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  });

  return {
    application,
    database,
    async restart() {
      await application.close();
      application = await startApplication(options);
      return application;
    },
  };
}

const cases: Array<{ provider: Provider; replacement: string }> = [
  { provider: 'discord', replacement: 'replacement-secret' },
  { provider: 'discord', replacement: 'original-secret' },
  { provider: 'telegram', replacement: 'replacement-secret' },
  { provider: 'telegram', replacement: 'original-secret' },
];

test.each(cases)(
  '$provider recreation retains credentials and history after restart: $replacement',
  async ({ provider, replacement }) => {
    const f = await applicationFixture();
    const { services, url } = f.application;
    const { sqlite } = f.database;
    const repository = createChannelsRepository(f.database);
    const old = await services.channels.saveIntegration(provider, 'original-secret', ['sender']);
    const session = await services.sessions.createForAgent(old.agent_id!);
    const transcript = readFileSync(session.session_file!);
    const binding = repository.insertBinding({
      connection_id: old.id,
      channel_key: 'room',
      guild_key: '',
      thread_key: '',
      scope_key: 'sender',
      session_id: session.id,
      state: 'active',
      epoch: 1,
    });
    const event = repository.insertEvent({
      connection_id: old.id,
      binding_id: binding.id,
      event_key: 'incoming',
      connection_epoch: old.epoch,
      binding_epoch: binding.epoch,
      payload: {
        event_key: 'incoming',
        kind: 'message',
        actor_key: 'sender',
        channel_key: 'room',
        text: 'Private',
      },
      state: 'completed',
      turn_id: null,
      prepared_input: null,
      media_artifacts: {},
      error: null,
      interaction_ack_state: null,
      admission_session_id: session.id,
    });
    const secret = sqlite
      .prepare('SELECT * FROM secret_metadata WHERE key = ?')
      .get(old.secret_ref);
    const deletion = await fetch(`${url}/api/ui/agents/${old.agent_id}`, { method: 'DELETE' });

    expect(deletion.status, await deletion.text()).toBe(204);

    const retained = () => ({
      connection: sqlite.prepare('SELECT * FROM channel_connections WHERE id = ?').get(old.id),
      bot: sqlite.prepare('SELECT * FROM agents WHERE id = ?').get(old.agent_id!),
      session: sqlite.prepare('SELECT * FROM remote_sessions WHERE id = ?').get(session.id),
      binding: sqlite.prepare('SELECT * FROM channel_bindings WHERE id = ?').get(binding.id),
      event: sqlite.prepare('SELECT * FROM channel_events WHERE id = ?').get(event.id),
      secret: sqlite.prepare('SELECT * FROM secret_metadata WHERE key = ?').get(old.secret_ref),
    });
    const before = retained();
    const blank = await fetch(`${url}/api/ui/connections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider, bot_token: '', allowed_sender_ids: ['sender'] }),
    });

    expect(blank.status).toBe(422);
    expect(retained()).toEqual(before);

    const created = await fetch(`${url}/api/ui/connections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider, bot_token: replacement, allowed_sender_ids: ['sender'] }),
    });

    expect(created.status, await created.text()).toBe(201);

    const fresh = services.channels.listConnections()[0]!;
    const newSession = await services.sessions.createForAgent(fresh.agent_id!);

    expect(fresh.id).not.toBe(old.id);
    expect(fresh.agent_id).not.toBe(old.agent_id);
    expect(fresh.secret_ref).not.toBe(old.secret_ref);
    expect(newSession.id).not.toBe(session.id);
    expect(newSession.session_file).not.toBe(session.session_file);
    expect(retained()).toEqual(before);
    expect(before.secret).toEqual(secret);

    const restarted = await f.restart();

    expect(retained()).toEqual(before);
    expect(readFileSync(session.session_file!)).toEqual(transcript);
    expect(await restarted.services.settings.fetchSecret(old.secret_ref)).toBe('original-secret');
    expect(await restarted.services.settings.fetchSecret(fresh.secret_ref)).toBe(replacement);
    expect(restarted.services.channels.listConnections()).toEqual([fresh]);
    expect(restarted.services.agents.get(old.agent_id)).toBeNull();
    expect(restarted.services.sessions.get(session.id)).toBeNull();
    expect(restarted.services.sessions.get(newSession.id)).not.toBeNull();
    expect(repository.listBindings()).toEqual([]);
    expect(repository.listEvents()).toEqual([]);
    expect(sqlite.prepare('SELECT * FROM secret_metadata').all()).toHaveLength(2);
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  },
);
