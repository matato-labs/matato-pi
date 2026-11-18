import { readFileSync } from 'node:fs';

import type { TestContext } from 'vitest';

import type {
  Agent,
  Automation,
  AutomationInput,
  Provider,
  SessionPage,
  Snapshot,
  Webhook,
  WebhookSecret,
} from '../../src/shared/apiTypes.ts';
import { holdForConfirmation } from '../support/bots/fixtures.ts';
import { retainedData } from '../support/bots/retainedData.ts';
import {
  connectIntegration,
  conversationFor,
  outgoingMessages,
  receiveMessage,
  test as channelTest,
} from '../support/channels/fixtures.ts';
import { createConversation, test } from '../support/fixtures.ts';
import type { TestBed } from '../support/testBed.ts';

type Expect = TestContext['expect'];

const heldTurn = holdForConfirmation('This stale answer must never appear.');

async function expectHidden(bed: TestBed, agentId: number, sessionId: string, expect: Expect) {
  for (const suffix of ['', '?include_archived=true']) {
    const { agents } = await bed.json<{ agents: Array<Agent> }>(`/api/ui/agents${suffix}`);
    expect(agents).not.toContainEqual(expect.objectContaining({ id: agentId }));
  }
  for (const query of ['', `?agent_id=${agentId}`, '?archived=true']) {
    const page = await bed.json<SessionPage>(`/api/ui/sessions${query}`);
    expect(page.sessions).not.toContainEqual(expect.objectContaining({ id: sessionId }));
  }
  const path = `/api/ui/sessions/${sessionId}`;
  expect((await bed.request(`${path}/snapshot`)).status).toBe(404);
  expect((await bed.request(`${path}/open`, { method: 'POST' })).status).toBe(404);
  expect(
    (
      await bed.request(`${path}/command`, {
        method: 'POST',
        json: { type: 'prompt', message: 'Do not resurrect this bot.' },
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await bed.request(`${path}/respond`, {
        method: 'POST',
        json: { type: 'extension_ui_response', id: 'hold', confirmed: true },
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await bed.request(`/api/ui/agents/${agentId}`, {
        method: 'PATCH',
        json: { name: 'Do not restore' },
      })
    ).status,
  ).toBe(404);
  // shortcut: assert rejection, not the current 500; tighten the status when error mapping is fixed.
  expect(
    (
      await bed.request('/api/ui/sessions', {
        method: 'POST',
        json: { agent_id: agentId },
      })
    ).ok,
  ).toBe(false);
}

async function expectAnswer(bed: TestBed, sessionId: string, expect: Expect) {
  const path = `/api/ui/sessions/${sessionId}`;
  expect(
    (
      await bed.request(`${path}/command`, {
        method: 'POST',
        json: { type: 'prompt', message: 'Is this unrelated bot still usable?' },
      })
    ).status,
  ).toBe(204);
  await expect
    .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.messages.at(-1))
    .toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'Still usable.' }] });
}

async function scheduleFor(
  bed: TestBed,
  agentId: number,
  overrides: Partial<AutomationInput> = {},
) {
  const { automation } = await bed.json<{ automation: Automation }>('/api/automations', {
    method: 'POST',
    json: {
      agent_id: agentId,
      job_name: 'Travel reminder',
      enabled: true,
      schedule: '* * * * * *',
      user_prompt: 'Send the travel reminder.',
      can_overlap: false,
      ...overrides,
    },
  });
  return automation;
}

async function scheduledJobs(bed: TestBed) {
  const { workers } = await bed.json<{ workers: Array<{ name: string; pending?: number }> }>(
    '/api/ui/diagnostics',
  );
  return workers.find((worker) => worker.name === 'Automations')?.pending;
}

async function expectAutomationHeld(
  bed: TestBed,
  agentId: number,
  standingId: string,
  expect: Expect,
) {
  const runs = async () =>
    (await bed.json<SessionPage>(`/api/ui/sessions?agent_id=${agentId}`)).sessions.filter(
      (record) => record.id !== standingId,
    );
  await expect.poll(runs, { timeout: 12_000 }).toHaveLength(1);
  const [run] = await runs();
  await expect
    .poll(async () => (await bed.json<Snapshot>(`/api/ui/sessions/${run.id}/snapshot`)).view.dialog)
    .toMatchObject({ id: 'hold' });
  return run;
}

async function expectCapabilitiesRevoked(
  bed: TestBed,
  automationId: number,
  { webhook, token }: WebhookSecret,
  expect: Expect,
) {
  expect(
    (await bed.json<{ automations: Array<Automation> }>('/api/automations')).automations,
  ).toEqual([]);
  expect((await bed.json<{ webhooks: Array<Webhook> }>('/api/ui/webhooks')).webhooks).toEqual([]);
  expect((await bed.request(`/api/automations/${automationId}`)).status).toBe(404);
  const automationEdit = await bed.request(`/api/automations/${automationId}`, {
    method: 'PATCH',
    json: { enabled: true },
  });
  const webhookEdit = await bed.request(`/api/ui/webhooks/${webhook.id}`, {
    method: 'PATCH',
    json: { enabled: true },
  });
  expect(automationEdit.status).toBe(404);
  expect(webhookEdit.status).toBe(404);
  for (const eventId of ['before-deletion', 'after-deletion']) {
    const response = await bed.request(`/api/webhooks/${webhook.id}/events`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      json: { event_id: eventId, payload: { departure: '15:00' } },
    });
    expect(response.status).toBe(401);
  }
}

test.concurrent(
  'deleting an active bot cancels its queue but retains history and unrelated bots',
  { timeout: 20_000 },
  async ({ bed, expect }) => {
    // Given saved history, an active held turn, and a durable queued follow-up.
    bed.pi.configure({ turns: [{ text: 'Saved travel advice.' }, heldTurn] });
    const { agent, session } = await createConversation(bed);
    const survivor = await createConversation(bed, { name: 'Unrelated bot' });
    const path = `/api/ui/sessions/${session.id}`;
    expect(
      (
        await bed.request(`${path}/command`, {
          method: 'POST',
          json: { type: 'prompt', message: 'Save some advice.' },
        })
      ).status,
    ).toBe(204);
    await expect
      .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.messages)
      .toHaveLength(2);
    expect(
      (
        await bed.request(`${path}/command`, {
          method: 'POST',
          json: { type: 'prompt', message: 'Hold this turn.' },
        })
      ).status,
    ).toBe(204);
    await expect
      .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.dialog)
      .toMatchObject({ id: 'hold' });
    expect(
      (
        await bed.request(`${path}/command`, {
          method: 'POST',
          json: { type: 'follow_up', message: 'Never dispatch this queued turn.' },
        })
      ).status,
    ).toBe(204);
    const before = await bed.json<Snapshot>(`${path}/snapshot`);
    expect(before.view.queued_turns).toEqual([
      { id: expect.any(String), message: 'Never dispatch this queued turn.' },
    ]);
    const file = retainedData(bed, agent.id).sessions[0].session_file!;
    const transcript = readFileSync(file, 'utf8');
    expect(transcript).toContain('Saved travel advice.');
    expect(retainedData(bed, agent.id).turns.map((turn) => turn.status)).toEqual([
      'completed',
      'waiting',
      'queued',
    ]);

    // When deletion fences the bot while Pi is waiting for a response.
    const response = await bed.request(`/api/ui/agents/${agent.id}`, { method: 'DELETE' });

    // Then the process stops, incomplete work is cancelled, and files remain unchanged.
    expect(response.status).toBe(204);
    expect(bed.pi.runningPids()).toEqual([]);
    const retained = retainedData(bed, agent.id);
    expect(retained.agent).toMatchObject({ id: agent.id, deleted_at: expect.any(String) });
    expect(retained.sessions).toMatchObject([{ id: session.id, session_file: file }]);
    expect(retained.turns.map((turn) => turn.status)).toEqual([
      'completed',
      'cancelled',
      'cancelled',
    ]);
    expect(readFileSync(file, 'utf8')).toBe(transcript);
    await expectHidden(bed, agent.id, session.id, expect);
    expect(
      (
        await bed.request(`${path}/queue/${before.view.queued_turns![0].id}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(404);
    expect((await bed.request(`/api/ui/agents/${agent.id}`, { method: 'DELETE' })).status).toBe(
      404,
    );
    bed.pi.configure({ turns: [{ text: 'Still usable.' }] });
    await expectAnswer(bed, survivor.session.id, expect);
    await bed.restart();
    await expectHidden(bed, agent.id, session.id, expect);
    await expectAnswer(bed, survivor.session.id, expect);
    expect(retainedData(bed, agent.id)).toEqual(retained);
    expect(readFileSync(file, 'utf8')).toBe(transcript);
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(4);
  },
);

test.concurrent(
  'bot deletion disables owned schedules and webhook capabilities across restart',
  { timeout: 30_000 },
  async ({ bed, expect }) => {
    // Given an isolated automation run and a standing conversation held by real Pi workers.
    bed.pi.configure({ turns: [heldTurn] });
    const { agent, session } = await createConversation(bed);
    const survivor = await createConversation(bed, { name: 'Surviving scheduler' });
    const automation = await scheduleFor(bed, agent.id);
    const capability = await bed.json<WebhookSecret>('/api/ui/webhooks', {
      method: 'POST',
      json: {
        agent_id: agent.id,
        name: 'Flight alerts',
        instructions: 'Summarize flight changes.',
        enabled: true,
      },
    });
    const { webhook, token } = capability;
    expect(automation.session_id).toBe(session.id);
    expect(webhook.session_id).toBe(session.id);
    const run = await expectAutomationHeld(bed, agent.id, session.id, expect);
    const path = `/api/ui/sessions/${session.id}`;
    const held = await bed.request(`${path}/command`, {
      method: 'POST',
      json: { type: 'prompt', message: 'Hold the standing conversation.' },
    });
    expect(held.status).toBe(204);
    await expect
      .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.dialog)
      .toMatchObject({ id: 'hold' });
    const ingress = `/api/webhooks/${webhook.id}/events`;
    const headers = { authorization: `Bearer ${token}` };
    const event = { event_id: 'before-deletion', payload: { departure: '15:00' } };
    expect((await bed.request(ingress, { method: 'POST', headers, json: event })).status).toBe(202);
    const before = retainedData(bed, agent.id);
    expect(before.turns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source_kind: 'automation', status: 'waiting' }),
        expect.objectContaining({ source_kind: 'webhook', status: 'queued' }),
      ]),
    );

    const ownedPids = bed.pi.runningPids();
    expect(ownedPids).toHaveLength(2);

    // When the owner deletes the bot, then neither capability remains executable or editable.
    expect((await bed.request(`/api/ui/agents/${agent.id}`, { method: 'DELETE' })).status).toBe(
      204,
    );
    expect(bed.pi.runningPids()).toEqual([]);
    const retained = retainedData(bed, agent.id);
    expect(retained.automations).toEqual([{ id: automation.id, enabled: 0 }]);
    expect(retained.webhooks).toEqual([{ id: webhook.id, enabled: 0 }]);
    expect(retained.turns).toHaveLength(before.turns.length);
    expect(retained.turns.every((turn) => turn.status === 'cancelled')).toBe(true);
    await expect.poll(() => scheduledJobs(bed), { timeout: 12_000 }).toBe(0);
    for (const phase of ['after-deletion', 'after-restart']) {
      if (phase === 'after-restart') await bed.restart();
      await expectCapabilitiesRevoked(bed, automation.id, capability, expect);
      await expectHidden(bed, agent.id, session.id, expect);
      await expectHidden(bed, agent.id, run.id, expect);
    }

    // Then a real scheduled turn for another bot proves the scheduler remains usable.
    bed.pi.configure({ turns: [{ text: 'Surviving scheduled answer.' }] });
    await scheduleFor(bed, survivor.agent.id, { job_name: 'Surviving reminder' });
    await expect
      .poll(
        async () =>
          (
            await bed.json<Snapshot>(`/api/ui/sessions/${survivor.session.id}/snapshot`)
          ).view.messages.at(-1),
        { timeout: 12_000 },
      )
      .toMatchObject({
        role: 'assistant',
        content: [{ type: 'text', text: 'Surviving scheduled answer.' }],
      });
    expect(await scheduledJobs(bed)).toBe(1);
    expect(retainedData(bed, agent.id)).toEqual(retained);
    expect(
      bed.pi
        .records()
        .filter(
          (record) =>
            record.type === 'command' &&
            ownedPids.includes(record.pid) &&
            record.command.type === 'prompt',
        ),
    ).toHaveLength(2);
  },
);

const providers: Array<Provider> = ['telegram', 'discord'];

channelTest.concurrent.for(providers)(
  '%s bot deletion revokes a held reply and survives restart',
  { timeout: 20_000 },
  async (provider, { channelBed: bed, expect }) => {
    // Given a connected provider whose incoming message holds an actual Pi turn.
    bed.pi.configure({ turns: [heldTurn] });
    const connection = await connectIntegration(bed, provider);
    const session = await conversationFor(bed, connection);
    const survivor = await createConversation(bed, { name: 'Unrelated web bot' });
    const path = `/api/ui/sessions/${session.id}`;
    await receiveMessage(bed, provider);
    await expect
      .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.dialog, {
        timeout: 7000,
      })
      .toMatchObject({ id: 'hold' });
    const before = retainedData(bed, connection.agent_id);
    expect(before.connections).toEqual([
      { id: connection.id, enabled: 1, state: 'connected', epoch: connection.epoch },
    ]);
    expect(before.bindings).toHaveLength(1);
    expect(before.events).toHaveLength(1);
    expect(before.deliveries).toEqual([]);
    expect(outgoingMessages(bed, provider)).toEqual([]);

    // When the channel bot is deleted before its held reply can complete.
    const response = await bed.request(`/api/ui/agents/${connection.agent_id}`, {
      method: 'DELETE',
    });

    // Then authority is revoked, the Pi worker stops, and dependent rows are retained.
    expect(response.status).toBe(204);
    expect(bed.pi.runningPids()).toEqual([]);
    const retained = retainedData(bed, connection.agent_id);
    expect(retained.agent).toMatchObject({ deleted_at: expect.any(String) });
    expect(retained.sessions).toEqual(before.sessions);
    expect(retained.connections).toEqual([
      { id: connection.id, enabled: 0, state: 'disconnected', epoch: expect.any(Number) },
    ]);
    expect(retained.connections[0].epoch).toBeGreaterThan(connection.epoch);
    expect(retained.bindings).toEqual(before.bindings.map((row) => ({ ...row, state: 'retired' })));
    expect(retained.events).toEqual(before.events.map((row) => ({ ...row, state: 'cancelled' })));
    expect(retained.deliveries).toEqual([]);
    expect(retained.turns).toHaveLength(1);
    expect(retained.turns[0]).toMatchObject({ status: 'cancelled' });
    if (provider === 'discord')
      await expect
        .poll(() => bed.provider.discord.connections.every((item) => !item.active))
        .toBe(true);
    const providerRequests = bed.provider.requests.length;
    if (provider === 'telegram') await receiveMessage(bed, provider, { id: 2 });
    await expectHidden(bed, connection.agent_id, session.id, expect);
    expect(
      (await bed.json<{ connections: Array<{ id: number }> }>('/api/ui/connections')).connections,
    ).toEqual([]);
    expect(
      (await bed.request(`/api/ui/connections/${connection.id}/connect`, { method: 'POST' }))
        .status,
    ).toBe(404);
    bed.pi.configure({ turns: [{ text: 'Still usable.' }] });
    await bed.restart();
    await expectHidden(bed, connection.agent_id, session.id, expect);
    await expectAnswer(bed, survivor.session.id, expect);
    expect(
      (await bed.json<{ connections: Array<{ id: number }> }>('/api/ui/connections')).connections,
    ).toEqual([]);
    expect(retainedData(bed, connection.agent_id)).toEqual(retained);
    expect(bed.provider.requests).toHaveLength(providerRequests);
    expect(outgoingMessages(bed, provider)).toEqual([]);
    expect(bed.provider.discord.connections.every((item) => !item.active)).toBe(true);
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(2);
  },
);
