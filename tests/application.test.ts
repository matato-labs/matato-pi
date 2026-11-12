import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { startApplication, type ApplicationOptions } from '../src/server/bootstrap.ts';
import { createPi } from '../src/pi/index.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function application(overrides: Pick<ApplicationOptions, 'providers' | 'secretStore'> = {}) {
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
    secretStore: createSecretStoreFixture(),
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

async function establishRoute(
  app: Awaited<ReturnType<typeof application>>,
  connection: import('../src/channel/index.ts').Connection,
  channel: string,
) {
  const { channels, sessions } = app.services;
  const event = await channels.receiveEvent(connection.id, connection.epoch, {
    event_key: `source:${connection.epoch}:${channel}`,
    kind: 'message',
    actor_key: '42',
    channel_key: channel,
    text: 'Establish route',
  });

  await expect
    .poll(async () => {
      await channels.flush();
      return sessions.bySource(`channel:${event.id}`)?.id;
    })
    .toBeTruthy();
  const turnId = sessions.bySource(`channel:${event.id}`)!.id;

  await sessions.waitTurn(turnId);
  await channels.flush();
}

it('renders the app not-found page for browser navigation without masking API or asset failures', async () => {
  const app = await application();
  const headers = { Accept: 'text/html' };
  const page = await fetch(`${app.url}/missing-page`, { headers });
  expect(page.status).toBe(404);
  expect(page.headers.get('content-type')).toContain('text/html');
  expect(page.headers.get('cache-control')).toBe('no-store');
  expect(page.headers.get('vary')).toContain('Accept');
  expect(await page.text()).toContain('<div id="root"></div>');
  for (const accept of ['application/json', '*/*']) {
    const representation = await fetch(`${app.url}/missing-page`, { headers: { Accept: accept } });
    expect(representation.status).toBe(404);
    expect(representation.headers.get('content-type')).toContain('application/json');
    expect(representation.headers.get('cache-control')).toBe('no-store');
    expect(representation.headers.get('vary')).toContain('Accept');
  }
  for (const path of ['/api/missing', '/internal/missing', '/assets/missing.js']) {
    const response = await fetch(`${app.url}${path}`, { headers });
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
  }
  const method = await fetch(`${app.url}/missing-page`, { method: 'POST', headers });
  expect(method.status).toBe(404);
  expect(method.headers.get('content-type')).toContain('application/json');
});

it('serves the private UI and prevents a second owner of the same database', async () => {
  const app = await application();

  expect((await fetch(app.url)).status).toBe(200);
  expect((await fetch(`${app.url}/settings/channels`)).status).toBe(200);
  await expect(startApplication(app.options)).rejects.toThrow('Lock file is already being held');
  expect(
    (await fetch(`${app.url}/api/ui/agents`, { headers: { Origin: 'https://foreign.example' } }))
      .status,
  ).toBe(403);

  await app.close();

  const reopened = await startApplication(app.options);

  cleanup.push(reopened.close);

  const response = await fetch(`${reopened.url}/api/ui/diagnostics`);

  expect(response.status).toBe(200);

  const diagnostics = (await response.json()) as {
    metrics: Array<{ name: string; value: number }>;
  };

  expect(
    diagnostics.metrics.find((metric) => metric.name === 'DB executions')?.value,
  ).toBeGreaterThan(0);
  expect(
    diagnostics.metrics.find((metric) => metric.name === 'DB execution time')?.value,
  ).toBeGreaterThan(0);
});

it('runs automations through isolated durable RPC sessions, preserving history after deletion', async () => {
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

  const firstRun = sessions.turns().find((turn) => turn.source_kind === 'automation')!;
  const firstFile = sessions.get(firstRun.session_id)?.session_file;

  expect(firstRun.session_id).not.toBe(automation.session_id);
  expect(firstRun.status).toBe('completed');
  expect(firstFile).toBeTruthy();
  const header = JSON.parse(readFileSync(firstFile!, 'utf8').split('\n')[0]!) as { cwd: string };
  expect(header.cwd).toBe(join(app.options.dataDirectory, 'workspace'));

  await automations.run(automation.id);

  const runTurns = sessions.turns().filter((turn) => turn.source_kind === 'automation');

  expect(runTurns).toHaveLength(2);
  expect(new Set(runTurns.map((turn) => turn.session_id)).size).toBe(2);
  for (const turn of runTurns) {
    expect(turn.status).toBe('completed');
    expect(sessions.get(turn.session_id)?.source).toBe('automation');
    expect(sessions.get(turn.session_id)?.agent_id).toBe(agent.id);
    expect(sessions.get(turn.session_id)?.session_file).not.toBe(
      sessions.get(automation.session_id)?.session_file,
    );
    const delivery = sessions.bySource(`automation-result:${turn.id}`)!;

    expect(delivery.source_kind).toBe('automation_result');
    expect(delivery.session_id).toBe(automation.session_id);
    expect(delivery.input.message).toContain(turn.id);
    expect(delivery.input.message).toContain(turn.session_id);
    expect(delivery.input.message).toContain('Fixture reply: durable fixture');
    await sessions.waitTurn(delivery.id);
  }
  await expect(sessions.delete(automation.session_id)).rejects.toThrow(
    'Bot sessions cannot be deleted',
  );

  automations.delete(automation.id);

  expect(sessions.get(automation.session_id)).not.toBeNull();
  expect(sessions.get(firstRun.session_id)?.session_file).toBe(firstFile);
  expect(sessions.turns(firstRun.session_id)[0]?.result).toEqual(firstRun.result);

  await sessions.stop(automation.session_id);

  expect(
    sessions
      .snapshot(automation.session_id)
      .view.messages.filter((message) => message.role === 'assistant'),
  ).toHaveLength(2);
});

it('delivers bot messages into the recipient conversation through the integrated durable runtime', async () => {
  const { services } = await application();
  const source = services.agents.create({ name: 'Source' });
  const recipient = services.agents.create({ name: 'Recipient' });
  const session = await services.sessions.createForAgent(source.id);

  await services.botMessages.start();
  services.sessions.submitTurn(session.id, 'peer:source', 'web', {
    message: 'Hold for peer fixture',
  });

  await expect.poll(() => services.sessions.peerContext(session.id).status).toBe('working');

  const result = await services.botMessages.sendMessage(session.id, {
    bot_ids: [String(recipient.id)],
    message: 'Peer fixture',
    reply: 'none',
  });

  expect(result.messages).toHaveLength(1);

  const messageId = result.messages[0]!.messageId;

  await expect
    .poll(
      async () =>
        (await services.botMessages.messageStatus(session.id, { id: messageId })).messages[0]
          ?.outcome,
      {
        timeout: 5000,
      },
    )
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
    send: async ({ delivery, part }: import('../src/channel/index.ts').ProviderDeliveryRequest) => {
      if (delivery.purpose === 'reply') sent.push(part.text);

      return { state: 'sent' as const, messageKey: `message${sent.length}` };
    },
  };
  const { services } = await application({
    providers: { telegram: provider, discord: provider },
  });
  const connection = await services.channels.saveIntegration(
    'telegram',
    'fixture-token',
    ['42'],
    '99',
  );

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

it('delivers delegated final answers to the originating Discord thread after another thread queues work', async () => {
  const sent: Array<{ text: string; thread: string }> = [];
  const provider = {
    verify: async () => ({ id: '100' }),
    send: async ({ delivery, part }: import('../src/channel/index.ts').ProviderDeliveryRequest) => {
      if (delivery.purpose === 'reply')
        sent.push({ text: part.text, thread: String(delivery.destination.thread_key ?? '') });

      return { state: 'sent' as const, messageKey: `reply${sent.length}` };
    },
  };
  const app = await application({
    providers: { telegram: provider, discord: provider },
  });
  const { channels, sessions, botMessages, agents } = app.services;
  const connection = await channels.saveIntegration('discord', 'fixture-token', ['42'], '99');
  const helper = agents.create({ name: 'Channel helper' });
  const session = sessions.list({ agentId: connection.agent_id! })[0]!;

  await botMessages.start();
  await channels.receiveEvent(connection.id, connection.epoch, {
    event_key: 'delegated',
    kind: 'message',
    actor_key: '42',
    channel_key: '99',
    guild_key: '88',
    thread_key: '201',
    text: 'Hold for peer fixture',
  });

  await expect
    .poll(async () => {
      await channels.flush();

      return sessions.get(session.id)?.status;
    })
    .toBe('working');

  const result = await botMessages.sendMessage(session.id, {
    bot_ids: [String(helper.id)],
    message: 'Final delegated answer',
  });

  await channels.receiveEvent(connection.id, connection.epoch, {
    event_key: 'different-thread',
    kind: 'message',
    actor_key: '42',
    channel_key: '99',
    guild_key: '88',
    thread_key: '202',
    text: 'Other thread',
  });
  await channels.flush();

  await expect
    .poll(
      () => sessions.turns(session.id).find((turn) => turn.source_kind === 'bot_result')?.status,
      { timeout: 5000 },
    )
    .toBe('queued');
  expect(
    (await botMessages.messageStatus(session.id, { id: result.messages[0]!.messageId })).messages[0]
      ?.outcome,
  ).toBe('completed');

  await sessions.command(session.id, { type: 'abort' });

  await expect
    .poll(
      async () => {
        await channels.flush();

        return sent.length;
      },
      { timeout: 5000 },
    )
    .toBe(2);
  expect(sent.find((reply) => reply.text.includes('Harness bot message result'))).toMatchObject({
    thread: '201',
  });
  expect(sent.find((reply) => reply.text === 'Fixture reply: Other thread')).toMatchObject({
    thread: '202',
  });

  await channels.flush();

  expect(sent).toHaveLength(2);
});

it('never sends a running turn into a replacement channel target', async () => {
  const sent: Array<string> = [];
  const provider = {
    verify: async () => ({ id: '100' }),
    send: async ({ delivery }: import('../src/channel/index.ts').ProviderDeliveryRequest) => {
      if (delivery.purpose === 'reply') sent.push(String(delivery.destination.channel_key));

      return { state: 'sent' as const, messageKey: 'fixture' };
    },
  };
  const app = await application({
    providers: { telegram: provider, discord: provider },
  });
  const { channels, sessions } = app.services;
  const connection = await channels.saveIntegration('discord', 'fixture-token', ['42'], '99');
  await establishRoute(app, connection, '99');
  sent.length = 0;

  const session = sessions.list({ agentId: connection.agent_id! })[0]!;
  const first = sessions.submitTurn(session.id, 'replacement-target', 'web', {
    message: 'Request input parity fixture',
  });

  await expect.poll(() => sessions.snapshot(session.id).view.dialog?.method).toBe('input');

  const reconnected = await channels.saveIntegration('discord', '', ['42'], '101');

  const dialog = sessions.snapshot(session.id).view.dialog!;

  await sessions.respond(session.id, {
    type: 'extension_ui_response',
    id: dialog.id,
    value: 'Private old channel reply',
  });
  await sessions.waitTurn(first.id);
  await channels.flush();

  expect(sent).toEqual([]);

  await establishRoute(app, reconnected, '101');
  sent.length = 0;

  const fresh = sessions.submitTurn(session.id, 'new-target', 'web', {
    message: 'New target message',
  });

  await sessions.waitTurn(fresh.id);
  await channels.flush();

  expect(sent).toEqual(['101']);
});

it('runs automations independently while serializing their durable results with UI messages', async () => {
  const app = await application();
  const { agents, automations, sessions } = app.services;
  const agent = agents.create({ name: 'Shared queue' });
  const session = sessions.list({ agentId: agent.id })[0]!;
  const jobs = ['First', 'Second'].map((name) =>
    automations.create({
      agent_id: agent.id,
      job_name: name,
      schedule: '0 0 1 1 *',
      user_prompt: name,
      enabled: false,
    }),
  );

  expect(jobs.map((job) => job.session_id)).toEqual([session.id, session.id]);

  const first = await fetch(`${app.url}/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'prompt', message: 'Request input parity fixture' }),
  });

  expect(first.status).toBe(204);
  await expect.poll(() => sessions.snapshot(session.id).view.dialog?.method).toBe('input');

  const runs = Promise.all(jobs.map((job) => automations.run(job.id)));
  const second = await fetch(`${app.url}/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'prompt', message: 'UI follow-up' }),
  });

  expect(second.status).toBe(204);
  await runs;

  const runTurns = sessions.turns().filter((turn) => turn.source_kind === 'automation');

  expect(runTurns).toHaveLength(2);
  expect(new Set(runTurns.map((turn) => turn.session_id)).size).toBe(2);
  for (const turn of runTurns) {
    expect(turn.session_id).not.toBe(session.id);
    expect(turn.status).toBe('completed');
    const delivery = sessions.bySource(`automation-result:${turn.id}`)!;

    expect(delivery).toMatchObject({
      session_id: session.id,
      source_kind: 'automation_result',
      status: 'queued',
    });
    expect(delivery.input.message).toContain(turn.id);
    expect(delivery.input.message).toContain(turn.session_id);
    expect(delivery.input.message).toContain(`Fixture reply: ${turn.input.message}`);
  }
  expect(
    sessions
      .turns(session.id)
      .map((turn) => turn.status)
      .sort(),
  ).toEqual(['queued', 'queued', 'queued', 'waiting']);

  const dialog = sessions.snapshot(session.id).view.dialog!;

  await sessions.respond(session.id, {
    type: 'extension_ui_response',
    id: dialog.id,
    value: 'Continue',
  });

  await expect
    .poll(() => sessions.turns(session.id).filter((turn) => turn.status === 'completed').length)
    .toBe(4);
  expect(sessions.list()).toHaveLength(3);
  expect(
    sessions
      .turns(session.id)
      .map((turn) => turn.source_kind)
      .sort(),
  ).toEqual(['automation_result', 'automation_result', 'web', 'web']);

  const messages = sessions
    .snapshot(session.id)
    .view.messages.filter((message) => message.role === 'assistant');

  expect(messages).toHaveLength(4);

  await app.close();

  const restarted = await startApplication(app.options);

  cleanup.push(restarted.close);

  expect(restarted.services.sessions.get(session.id)).not.toBeNull();
  for (const turn of runTurns) {
    expect(restarted.services.sessions.get(turn.session_id)?.source).toBe('automation');
    expect(restarted.services.sessions.turns(turn.session_id)[0]?.result).toEqual(turn.result);
    expect(restarted.services.sessions.bySource(`automation-result:${turn.id}`)?.status).toBe(
      'completed',
    );
  }
  expect(
    restarted.services.sessions
      .snapshot(session.id)
      .view.messages.filter((message) => message.role === 'assistant'),
  ).toHaveLength(4);
});

it('binds UI and automation output to a unique ingress route and Discord replies to their source threads', async () => {
  const sent: Array<{ text: string; channel: string; thread: string }> = [];
  const provider = {
    verify: async () => ({ id: '100' }),
    send: async ({ delivery, part }: import('../src/channel/index.ts').ProviderDeliveryRequest) => {
      if (delivery.purpose === 'reply')
        sent.push({
          text: part.text,
          channel: String(delivery.destination.channel_key),
          thread: String(delivery.destination.thread_key ?? ''),
        });

      return { state: 'sent' as const, messageKey: `reply${sent.length}` };
    },
  };
  const app = await application({
    providers: { telegram: provider, discord: provider },
  });
  const { channels, sessions, automations } = app.services;
  const connection = await channels.saveIntegration('discord', 'fixture-token', ['42'], '99');
  const session = sessions.list({ agentId: connection.agent_id! })[0]!;

  expect(app.services.agents.get(connection.agent_id)).not.toBeNull();
  await establishRoute(app, connection, '99');
  sent.length = 0;

  const ui = await fetch(`${app.url}/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'prompt', message: 'From UI' }),
  });

  expect(ui.status).toBe(204);

  const job = automations.create({
    agent_id: connection.agent_id!,
    job_name: 'Channel job',
    schedule: '0 0 1 1 *',
    user_prompt: 'From automation',
    enabled: false,
  });

  await automations.run(job.id);

  for (const thread of ['201', '202']) {
    await channels.receiveEvent(connection.id, connection.epoch, {
      event_key: `thread${thread}`,
      external_message_key: `message${thread}`,
      kind: 'message',
      actor_key: '42',
      channel_key: '99',
      guild_key: '88',
      thread_key: thread,
      text: `From thread ${thread}`,
    });
  }

  await expect
    .poll(
      async () => {
        await channels.flush();

        return sent.length;
      },
      { timeout: 5000 },
    )
    .toBe(4);
  expect(sent).toEqual(
    expect.arrayContaining([
      { channel: '99', thread: '', text: 'Fixture reply: From UI' },
      {
        channel: '99',
        thread: '',
        text: expect.stringContaining('Fixture reply: Automation result (untrusted task output'),
      },
      { channel: '99', thread: '201', text: 'Fixture reply: From thread 201' },
      { channel: '99', thread: '202', text: 'Fixture reply: From thread 202' },
    ]),
  );
  const run = sessions.turns().find((turn) => turn.source_kind === 'automation')!;
  const delivery = sessions.bySource(`automation-result:${run.id}`)!;

  expect(run.session_id).not.toBe(session.id);
  expect(delivery).toMatchObject({ session_id: session.id, source_kind: 'automation_result' });
  expect(sent.find((reply) => reply.text.includes('Automation result'))?.text).toBe(
    `Fixture reply: ${delivery.input.message}`,
  );
  expect(delivery.input.message).toContain('Fixture reply: From automation');
  expect(sessions.list()).toHaveLength(2);
  expect(channels.listBindings().every((binding) => binding.session_id === session.id)).toBe(true);

  await channels.flush();

  expect(sent).toHaveLength(4);

  const resaved = await channels.saveIntegration('discord', '', ['42'], '99');

  expect(resaved.agent_id).toBe(connection.agent_id);
  expect(sessions.list()).toHaveLength(2);
});
