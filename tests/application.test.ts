import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { startApplication, type ApplicationOptions } from '../src/server/bootstrap.js';
import { createPi } from '../src/pi/index.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function application(overrides: Pick<ApplicationOptions, 'providers' | 'encryptionKey'> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'piApplication'));
  cleanup.push(async () => {
    rmSync(directory, { recursive: true, force: true });
  });
  const uiDirectory = join(directory, 'ui');
  mkdirSync(uiDirectory);
  writeFileSync(join(uiDirectory, 'index.html'), '<div id="root"></div>');
  const options = {
    uiDirectory,
    dataDirectory: directory,
    sessionDirectory: join(directory, 'sessions'),
    port: 0,
    startWorkers: false,
    telemetryEndpoint: '',
    pi: createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/fixtures/piRpc.mjs')],
      workingDirectory: directory,
    }),
    ...overrides,
  };
  const app = await startApplication(options);
  cleanup.push(app.close);
  app.services.sessions.start();
  return { ...app, options };
}

it('serves the private UI and prevents a second owner of the same database', async () => {
  const app = await application();
  expect((await fetch(app.url)).status).toBe(200);
  expect((await fetch(`${app.url}/settings/channels`)).status).toBe(200);
  await expect(startApplication(app.options)).rejects.toThrow('Lock file is already being held');
  expect((await fetch(`${app.url}/api/ui/agents`, { headers: { Origin: 'https://foreign.example' } })).status).toBe(
    403,
  );
  await app.close();
  const reopened = await startApplication(app.options);
  cleanup.push(reopened.close);
  const response = await fetch(`${reopened.url}/api/ui/diagnostics`);
  expect(response.status).toBe(200);
  const diagnostics = (await response.json()) as { metrics: Array<{ name: string; value: number }> };
  expect(diagnostics.metrics.find((metric) => metric.name === 'DB executions')?.value).toBeGreaterThan(0);
  expect(diagnostics.metrics.find((metric) => metric.name === 'DB execution time')?.value).toBeGreaterThan(0);
});

it('runs automations through real RPC using one durable session, preserving history after deletion', async () => {
  const app = await application();
  const { agents, automations, sessions } = app.services;
  const agent = agents.create({ name: 'Automation fixture' });
  const automation = automations.create({
    agent_id: agent.id,
    job_name: 'Fixture job',
    enabled: false,
    schedule: '0 0 1 1 *',
    user_prompt: 'durable fixture',
    can_overlap: false,
  });
  await automations.run(automation.id);
  const firstFile = sessions.get(automation.session_id)?.session_file;
  expect(firstFile).toBeTruthy();
  await automations.run(automation.id);
  expect(sessions.get(automation.session_id)?.session_file).toBe(firstFile);
  expect(
    sessions.snapshot(automation.session_id).view.messages.filter((message) => message.role === 'assistant'),
  ).toHaveLength(2);
  await expect(sessions.delete(automation.session_id)).rejects.toThrow('Delete the automation');
  automations.delete(automation.id);
  expect(sessions.get(automation.session_id)).not.toBeNull();
  await sessions.stop(automation.session_id);
  expect(
    sessions.snapshot(automation.session_id).view.messages.filter((message) => message.role === 'assistant'),
  ).toHaveLength(2);
});

it('delivers bot messages into a separate agent thread through the integrated durable runtime', async () => {
  const { services } = await application();
  const source = services.agents.create({ name: 'Source' });
  const recipient = services.agents.create({ name: 'Recipient' });
  const session = await services.sessions.createForAgent(source.id);
  await services.botMessages.start();
  await services.sessions.command(session.id, { type: 'prompt', message: 'Hold for peer fixture' });
  await expect.poll(() => services.sessions.peerContext(session.id).status).toBe('working');
  const result = await services.botMessages.sendMessage(session.id, {
    bot_ids: [String(recipient.id)],
    message: 'Peer fixture',
    reply: 'none',
  });
  expect(result.messages).toHaveLength(1);
  const messageId = result.messages[0]!.messageId;
  await expect
    .poll(async () => (await services.botMessages.messageStatus(session.id, { id: messageId })).messages[0]?.outcome, {
      timeout: 5000,
    })
    .toBe('completed');
  const status = await services.botMessages.messageStatus(session.id, { id: messageId });
  expect(status.messages[0]).toMatchObject({ outcome: 'completed', botId: String(recipient.id) });
  expect(status.messages[0]?.result).toContain('Peer fixture');
  expect(status.messages[0]?.result).toContain('"role":"assistant"');
  expect(status.messages[0]?.threadId).not.toBe(session.id);
});

it('ordinary channel conversations produce one durable assistant reply through the runtime adapter', async () => {
  const sent: Array<string> = [];
  const provider = {
    verify: async () => ({ id: '100' }),
    send: async ({ delivery, part }: import('../src/channel/index.js').ProviderDeliveryRequest) => {
      if (delivery.purpose === 'reply') sent.push(part.text);
      return { state: 'sent' as const, messageKey: `message${sent.length}` };
    },
  };
  const { services } = await application({
    providers: { telegram: provider, discord: provider },
    encryptionKey: Buffer.alloc(32, 7).toString('base64'),
  });
  const connection = await services.channels.saveIntegration('telegram', 'fixture-token', ['42']);
  await services.channels.receiveEvent(connection.id, connection.epoch, {
    event_key: 'event1',
    kind: 'message',
    actor_key: '42',
    channel_key: '99',
    external_message_key: '11',
    text: 'Channel parity',
  });
  await expect
    .poll(
      async () => {
        await services.channels.tick();
        return sent.length;
      },
      { timeout: 5000 },
    )
    .toBe(1);
  expect(sent[0]).toContain('Channel parity');
  await services.channels.tick();
  expect(sent).toHaveLength(1);
});
