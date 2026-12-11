import { safeChildEnvironment } from '../../src/pi/environment.ts';
import { promptsFor, snapshot, submitPrompt } from '../support/bots/fixtures.ts';
import { createConversation, test } from '../support/fixtures.ts';
import { transportEvidence } from '../support/pi/evidence.ts';
import { containsReply } from '../support/webSocket.ts';

test('Pi children inherit only host-issued browser bridge settings', ({ expect }) => {
  const env = safeChildEnvironment(
    {
      PATH: '/test/bin',
      WEB_APP_URL: 'http://untrusted.invalid',
      MATATO_PI_BRIDGE_TOKEN: 'inherited-token',
      MATATO_PI_SESSION_ID: 'inherited-session',
      MATATO_PI_BROWSER_EXECUTABLE: '/untrusted/browser',
      MATATO_PI_BROWSER_CDP_ENDPOINT: 'http://untrusted.invalid',
      PLAYWRIGHT_MCP_CDP_ENDPOINT: 'http://untrusted.invalid',
      PLAYWRIGHT_MCP_HEADLESS: 'false',
    },
    {
      WEB_APP_URL: 'http://127.0.0.1:43123',
      MATATO_PI_BRIDGE_TOKEN: 'issued-token',
      MATATO_PI_SESSION_ID: 'issued-session',
      MATATO_PI_BROWSER_EXECUTABLE: '/also-untrusted/browser',
    },
  );

  expect(env).toEqual({
    PATH: '/test/bin',
    WEB_APP_URL: 'http://127.0.0.1:43123',
    MATATO_PI_BRIDGE_TOKEN: 'issued-token',
    MATATO_PI_SESSION_ID: 'issued-session',
  });
});

test('fragmented UTF-8 and CRLF records preserve the Unicode reply', async ({ bed, expect }) => {
  const reply = 'Visit 🌍 Berlin.\r\nNext\u2028line\u2029paragraph.';
  const { session } = await createConversation(bed);
  bed.pi.configure({
    sessions: { [session.id]: { turns: [{ text: reply, wire: 'fragmented' }] } },
  });
  const events = await bed.events(session.id);
  await events.waitFor((frame) => frame.type === 'snapshot');

  await submitPrompt(bed, session.id, 'Preserve this answer exactly.');

  const answer = await events.waitFor(
    (frame) => frame.type === 'change' && containsReply(frame, '🌍'),
  );
  expect(answer).toMatchObject({
    change: {
      messages: expect.arrayContaining([
        expect.objectContaining({ role: 'assistant', content: [{ type: 'text', text: reply }] }),
      ]),
    },
  });
  await expect.poll(() => transportEvidence(bed, session.id).turns[0]?.status).toBe('completed');
  expect((await snapshot(bed, session.id)).view.messages[1].content).toEqual([
    { type: 'text', text: reply },
  ]);
  expect(transportEvidence(bed, session.id).messages[1].content).toEqual([
    { type: 'text', text: reply },
  ]);
}, 20_000);

test('after malformed JSON, a fresh user prompt resumes queued work without replaying the interrupted turn', async ({
  bed,
  expect,
}) => {
  const reason = 'Pi emitted malformed JSON';
  const { session } = await createConversation(bed);
  bed.pi.configure({
    sessions: { [session.id]: { turns: [{ wire: 'malformedJson' }] } },
  });
  const events = await bed.events(session.id);
  await events.waitFor((frame) => frame.type === 'snapshot');

  await submitPrompt(bed, session.id, 'Do not invent an answer after a protocol failure.');

  await events.waitFor((frame) => frame.type === 'change' && frame.change.fields?.error === reason);
  await expect.poll(() => transportEvidence(bed, session.id).turns[0]?.status).toBe('uncertain');
  const saved = transportEvidence(bed, session.id);
  expect(saved.turns).toEqual([
    expect.objectContaining({ status: 'uncertain', error: reason, result: null }),
  ]);
  expect(saved.messages.map((message) => message.role)).toEqual(['user']);
  expect((await snapshot(bed, session.id)).view.messages.map((message) => message.role)).toEqual([
    'user',
  ]);
  expect(events.frames.some((frame) => containsReply(frame, ''))).toBe(false);
  expect(promptsFor(bed, session.id)).toHaveLength(1);

  await bed.restart();

  expect((await snapshot(bed, session.id)).view.messages.map((message) => message.role)).toEqual([
    'user',
  ]);
  expect(transportEvidence(bed, session.id).turns).toEqual(saved.turns);
  expect(promptsFor(bed, session.id)).toHaveLength(1);

  bed.pi.configure({
    sessions: { [session.id]: { turns: [{ text: 'Follow-up done.' }, { text: 'Ready again.' }] } },
  });
  const queued = await bed.request(`/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    json: { type: 'follow_up', message: 'Keep my pending task.' },
  });
  expect(queued.status).toBe(204);
  expect(transportEvidence(bed, session.id).turns.map((turn) => turn.status)).toEqual([
    'uncertain',
    'queued',
  ]);
  const invalid = await bed.request(`/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: '   ' },
  });
  expect(invalid.status).toBe(422);
  expect(transportEvidence(bed, session.id).turns.map((turn) => turn.status)).toEqual([
    'uncertain',
    'queued',
  ]);

  await submitPrompt(bed, session.id, 'Start a new task.');

  await expect
    .poll(() => transportEvidence(bed, session.id).turns.map((turn) => turn.status))
    .toEqual(['cancelled', 'completed', 'completed']);
  expect(promptsFor(bed, session.id).map((prompt) => prompt.message)).toEqual([
    expect.stringContaining('Do not invent an answer'),
    expect.stringContaining('Keep my pending task.'),
    expect.stringContaining('Start a new task.'),
  ]);
}, 20_000);

test('a lost acknowledgement reaches the real 15-second RPC timeout without automatic retry', async ({
  bed,
  expect,
}) => {
  const { session } = await createConversation(bed);
  bed.pi.configure({
    sessions: { [session.id]: { turns: [{ dropAcknowledgement: true, hold: true }] } },
  });
  const started = performance.now();

  await submitPrompt(bed, session.id, 'The acknowledgement will be lost.');

  await expect
    .poll(() => transportEvidence(bed, session.id).turns[0]?.status, { timeout: 20_000 })
    .toBe('uncertain');
  expect(performance.now() - started).toBeGreaterThanOrEqual(15_000);
  expect(transportEvidence(bed, session.id).turns).toEqual([
    expect.objectContaining({
      status: 'uncertain',
      error: 'Pi command timed out; delivery is uncertain and was not retried',
      result: null,
      response: null,
    }),
  ]);
  expect((await bed.request(`/api/ui/models?session_id=${session.id}`)).status).toBe(200);
  expect(promptsFor(bed, session.id)).toHaveLength(1);
}, 35_000);
