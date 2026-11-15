import type { JsonObject } from '../../../src/domain/sessions/types.ts';
import {
  createBotPair,
  httpResults,
  promptsFor,
  snapshot,
  submitPrompt,
} from '../../support/bots/fixtures.ts';
import { retainedData } from '../../support/bots/retainedData.ts';
import { createConversation, test } from '../../support/fixtures.ts';
import { expectStoredCapability } from '../../support/security/storage.ts';
import { configureBridge, internalRequest } from '../../support/webhooks/bridge.ts';
import { createWebhook, deliverEvent, webhookInput } from '../../support/webhooks/fixtures.ts';

type InternalSecret = Awaited<ReturnType<typeof createWebhook>> &
  JsonObject & { event_path: string };

const internalInput = webhookInput({ name: 'Pi flight alerts', instructions: 'Summarize delays.' });

test.concurrent(
  'Pi manages its own webhook lifecycle and token responses forbid caching',
  { timeout: 20_000 },
  async ({ bed, expect }) => {
    // Given a known endpoint, management requests run inside its owner's real Pi worker.
    const { agent, session } = await createConversation(bed);
    const original = await createWebhook(bed, agent.id);
    const suffix = `/${original.webhook.id}`;
    configureBridge(bed, {
      [session.id]: [
        internalRequest(),
        internalRequest('', { method: 'POST', json: internalInput }),
        internalRequest(suffix, {
          method: 'PATCH',
          json: { name: 'Renamed by Pi', enabled: false },
        }),
        internalRequest(`${suffix}/rotate`, { method: 'POST', json: {} }),
        internalRequest(),
        internalRequest(suffix, { method: 'DELETE', json: {} }),
        internalRequest(),
        internalRequest(`${suffix}/rotate`, { method: 'POST', json: {} }),
      ],
    });

    // When Pi creates, lists, edits, rotates, and deletes through the actual bridge.
    await submitPrompt(bed, session.id, 'Manage my flight webhooks.');
    await expect.poll(() => httpResults(bed, session.id)).toHaveLength(8);
    const results = httpResults(bed, session.id);
    expect(results.map((result) => result.status)).toEqual([
      200, 201, 200, 200, 200, 204, 200, 404,
    ]);
    const created = results[1].body as InternalSecret;
    const rotated = results[3].body as InternalSecret;
    expect(results[0].body).toEqual({
      webhooks: [
        { ...original.webhook, event_path: `/api/webhooks/${original.webhook.id}/events` },
      ],
    });
    expect(created).toMatchObject({
      webhook: { ...internalInput, agent_id: agent.id, session_id: session.id },
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      event_path: `/api/webhooks/${created.webhook.id}/events`,
    });
    expect(created.webhook.id).not.toBe(original.webhook.id);
    expect(results[2].body).toMatchObject({
      webhook: { id: original.webhook.id, name: 'Renamed by Pi', enabled: false },
    });
    expect(rotated).toMatchObject({
      webhook: { id: original.webhook.id, name: 'Renamed by Pi', enabled: false },
      event_path: `/api/webhooks/${original.webhook.id}/events`,
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(rotated.token).not.toBe(original.token);
    expectStoredCapability(bed, created, [original.token, created.token, rotated.token], expect);
    expect(results[5].body).toBeNull();
    expect(results[6].body).toEqual({
      webhooks: [{ ...created.webhook, event_path: created.event_path }],
    });
    expect(results[7].body).toEqual({ error: 'Webhook not found' });

    // Then actual token responses are no-store, and list/edit bodies contain no token/hash.
    expect(results[1]).toMatchObject({
      method: 'POST',
      path: '/api/internal/webhooks',
      cacheControl: 'no-store',
    });
    expect(results[3]).toMatchObject({
      method: 'POST',
      path: `/api/internal/webhooks${suffix}/rotate`,
      cacheControl: 'no-store',
    });
    const publicBodies = JSON.stringify([
      results[0].body,
      results[2].body,
      results[4].body,
      results[6].body,
      created.webhook,
      rotated.webhook,
    ]);
    expect(publicBodies).not.toMatch(/token|token_hash/);
    for (const token of [original.token, created.token, rotated.token])
      expect(publicBodies).not.toContain(token);
    await expect.poll(async () => (await snapshot(bed, session.id)).view.status).toBe('settled');
    expect((await deliverEvent(bed, original)).status).toBe(401);
    expect((await deliverEvent(bed, created)).status).toBe(202);
    await expect
      .poll(() => retainedData(bed, agent.id).turns.map((turn) => turn.status))
      .toEqual(['completed', 'completed']);
    expect(promptsFor(bed, session.id)).toHaveLength(2);
  },
);

test.concurrent(
  'a recipient Pi worker cannot inspect or mutate another bot’s webhooks',
  { timeout: 20_000 },
  async ({ bed, expect }) => {
    // Given two live owners with known endpoints and separate bridge credentials.
    const { sender, recipient } = await createBotPair(bed);
    const foreign = await createWebhook(bed, sender.agent.id);
    const own = await createWebhook(bed, recipient.agent.id, { name: 'Recipient flight alerts' });
    const suffix = `/${foreign.webhook.id}`;
    configureBridge(bed, {
      [sender.session.id]: [internalRequest()],
      [recipient.session.id]: [
        internalRequest(),
        internalRequest(suffix, { method: 'PATCH', json: { name: 'Stolen' } }),
        internalRequest(`${suffix}/rotate`, { method: 'POST', json: {} }),
        internalRequest(suffix, { method: 'DELETE', json: {} }),
        internalRequest('', { headers: { 'x-matato-pi-session': sender.session.id } }),
        internalRequest('', { headers: { authorization: 'Bearer forged' } }),
        internalRequest('', {
          method: 'POST',
          json: { ...internalInput, agent_id: sender.agent.id },
        }),
        internalRequest('', { method: 'POST', json: { ...internalInput, enabled: 'true' } }),
        internalRequest(`/${own.webhook.id}`, {
          method: 'PATCH',
          json: { instructions: 'My new instructions.' },
        }),
        internalRequest(),
      ],
    });

    // When each worker uses its own credential, foreign IDs are hidden with 404, not ownership details.
    await Promise.all([
      submitPrompt(bed, sender.session.id),
      submitPrompt(bed, recipient.session.id),
    ]);
    await expect.poll(() => httpResults(bed, sender.session.id)).toHaveLength(1);
    await expect.poll(() => httpResults(bed, recipient.session.id)).toHaveLength(10);
    const results = httpResults(bed, recipient.session.id);
    expect(results.map((result) => result.status)).toEqual([
      200, 404, 404, 404, 403, 401, 422, 422, 200, 200,
    ]);
    expect(httpResults(bed, sender.session.id)[0].body).toEqual({
      webhooks: [{ ...foreign.webhook, event_path: `/api/webhooks/${foreign.webhook.id}/events` }],
    });
    expect(results[0].body).toEqual({
      webhooks: [{ ...own.webhook, event_path: `/api/webhooks/${own.webhook.id}/events` }],
    });
    for (const result of results.slice(1, 4))
      expect(result.body).toEqual({ error: 'Webhook not found' });
    expect(results[8].body).toMatchObject({
      webhook: { id: own.webhook.id, instructions: 'My new instructions.' },
    });
    expect(results[9].body).toMatchObject({
      webhooks: [{ id: own.webhook.id, instructions: 'My new instructions.' }],
    });
    expect(JSON.stringify(results.map((result) => result.body))).not.toMatch(/token|token_hash/);

    // Then the foreign capability still works and invalid management did not create extra work.
    await expect.poll(() => retainedData(bed, sender.agent.id).turns[0]?.status).toBe('completed');
    await expect
      .poll(() => retainedData(bed, recipient.agent.id).turns[0]?.status)
      .toBe('completed');
    expect(retainedData(bed, sender.agent.id).webhooks).toEqual([
      { id: foreign.webhook.id, enabled: 1 },
    ]);
    expect(retainedData(bed, recipient.agent.id).webhooks).toEqual([
      { id: own.webhook.id, enabled: 1 },
    ]);
    expect((await deliverEvent(bed, foreign)).status).toBe(202);
    expect((await deliverEvent(bed, own)).status).toBe(202);
    await expect
      .poll(() => retainedData(bed, sender.agent.id).turns.map((turn) => turn.status))
      .toEqual(['completed', 'completed']);
    await expect
      .poll(() => retainedData(bed, recipient.agent.id).turns.map((turn) => turn.status))
      .toEqual(['completed', 'completed']);
    expect(promptsFor(bed, sender.session.id)).toHaveLength(2);
    expect(promptsFor(bed, recipient.session.id)).toHaveLength(2);
  },
);
