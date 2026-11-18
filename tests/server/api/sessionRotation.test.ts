import { readFileSync, writeFileSync } from 'node:fs';

import {
  confirmTurn,
  holdForConfirmation,
  promptsFor,
  snapshot,
  submitPrompt,
} from '../../support/bots/fixtures.ts';
import { retainedData } from '../../support/bots/retainedData.ts';
import { createConversation, test } from '../../support/fixtures.ts';
import { webPrompt } from '../../support/sessions/fixtures.ts';

test('context rotation preserves the old transcript and executes queued turns once across restart', async ({
  bed,
  expect,
}) => {
  // Given a held answer that exceeds the model's rotation limit and two queued prompts.
  const model = { provider: 'mock', id: 'small', contextWindow: 2000 };
  const answer = 'Saved travel advice. '.repeat(90);
  bed.pi.configure({ models: [model], turns: [holdForConfirmation(answer)] });
  const { agent, session } = await createConversation(bed);
  await submitPrompt(bed, session.id, 'Save the old advice.');
  await expect
    .poll(async () => (await snapshot(bed, session.id)).view.dialog)
    .toMatchObject({ id: 'hold' });
  const oldFile = retainedData(bed, agent.id).sessions[0]!.session_file!;
  const oldPrefix = readFileSync(oldFile, 'utf8');
  await submitPrompt(bed, session.id, 'First queued question.');
  await submitPrompt(bed, session.id, 'Second queued question.');
  const queued = (await snapshot(bed, session.id)).view.queued_turns!;
  expect(queued.map((turn) => turn.message)).toEqual([
    'First queued question.',
    'Second queued question.',
  ]);

  // When completion triggers rotation, only the new worker reads the replacement scenario.
  bed.pi.configure({
    models: [model],
    turns: [{ text: 'First queued answer.' }, { text: 'Second queued answer.' }],
  });
  await confirmTurn(bed, session.id);
  await expect
    .poll(async () => retainedData(bed, agent.id).turns.map((turn) => turn.status))
    .toEqual(['completed', 'completed', 'completed']);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.status).toBe('settled');

  // Then bot identity and queued turn identities survive, while the old history is archived.
  const current = await snapshot(bed, session.id);
  expect(current.metadata).toMatchObject({ id: session.id, agent_id: agent.id });
  const newFile = retainedData(bed, agent.id).sessions.find(
    (row) => row.id === session.id,
  )!.session_file!;
  expect(newFile).not.toBe(oldFile);
  const oldHeader = JSON.parse(oldPrefix.split('\n')[0]!) as { id: string };
  const newHeader = JSON.parse(readFileSync(newFile, 'utf8').split('\n')[0]!) as { id: string };
  expect(newHeader.id).not.toBe(oldHeader.id);
  expect(current.view.messages).toEqual([
    { role: 'user', content: webPrompt('First queued question.') },
    expect.objectContaining({ content: [{ type: 'text', text: 'First queued answer.' }] }),
    { role: 'user', content: webPrompt('Second queued question.') },
    expect.objectContaining({ content: [{ type: 'text', text: 'Second queued answer.' }] }),
  ]);
  expect(current.view.queued_turns).toEqual([]);
  const retained = retainedData(bed, agent.id);
  expect(retained.turns.map((turn) => turn.id)).toEqual([
    expect.any(String),
    ...queued.map((turn) => turn.id),
  ]);
  expect(retained.turns.every((turn) => turn.session_id === session.id)).toBe(true);
  const history = await bed.json<{ sessions: Array<typeof session> }>(
    `/api/ui/sessions?agent_id=${agent.id}&archived=true`,
  );
  expect(history.sessions).toHaveLength(1);
  const archived = await snapshot(bed, history.sessions[0]!.id);
  expect(retained.sessions.find((row) => row.id === history.sessions[0]!.id)?.session_file).toBe(
    oldFile,
  );
  expect(archived.view.messages).toHaveLength(2);
  expect(archived.view.messages[1]).toMatchObject({ content: [{ type: 'text', text: answer }] });
  const oldTranscript = readFileSync(oldFile, 'utf8');
  expect(oldTranscript.startsWith(oldPrefix)).toBe(true);
  expect(oldTranscript).not.toContain('queued question');
  expect(promptsFor(bed, session.id).map((command) => command.message)).toEqual(
    ['Save the old advice.', ...queued.map((turn) => turn.message)].map(webPrompt),
  );

  await bed.restart();
  expect(
    (await bed.request(`/api/ui/sessions/${session.id}/open`, { method: 'POST' })).status,
  ).toBe(204);
  const restored = await snapshot(bed, session.id);
  expect(restored.view.messages).toEqual(current.view.messages);
  expect(restored.view.token_usage).toEqual(current.view.token_usage);
  expect(retainedData(bed, agent.id)).toEqual(retained);
  expect(readFileSync(oldFile, 'utf8')).toBe(oldTranscript);
  expect(promptsFor(bed, session.id)).toHaveLength(3);
});

test('reset replaces an unreadable standing transcript without losing it', async ({
  bed,
  expect,
}) => {
  // Given a saved transcript that prevents the bot from opening.
  const { agent, session } = await createConversation(bed);
  expect(
    (await bed.request(`/api/ui/sessions/${session.id}/open`, { method: 'POST' })).status,
  ).toBe(204);
  const oldFile = retainedData(bed, agent.id).sessions[0]!.session_file!;
  expect(
    (await bed.request(`/api/ui/sessions/${session.id}/stop`, { method: 'POST' })).status,
  ).toBe(204);
  const corrupt = 'Invalid transcript header\n';
  writeFileSync(oldFile, corrupt);
  expect((await bed.request(`/api/ui/sessions/${session.id}/open`, { method: 'POST' })).ok).toBe(
    false,
  );

  // When an operator resets the session and sends a new prompt.
  bed.pi.configure({ turns: [{ text: 'Fresh answer.' }] });
  const response = await bed.request(`/api/ui/agents/${agent.id}/reset-session`, {
    method: 'POST',
  });
  expect(response.status).toBe(204);
  expect((await snapshot(bed, session.id)).view.messages).toEqual([]);
  await submitPrompt(bed, session.id, 'Start again.');

  // Then the same bot and session answer using the fresh transcript.
  await expect
    .poll(async () => (await snapshot(bed, session.id)).view.messages)
    .toEqual([
      { role: 'user', content: webPrompt('Start again.') },
      expect.objectContaining({ content: [{ type: 'text', text: 'Fresh answer.' }] }),
    ]);
  const retained = retainedData(bed, agent.id).sessions;
  expect(retained.find((row) => row.id === session.id)?.session_file).not.toBe(oldFile);
  const history = await bed.json<{ sessions: Array<typeof session> }>(
    `/api/ui/sessions?agent_id=${agent.id}&archived=true`,
  );
  expect(history.sessions).toHaveLength(1);
  expect(retained.find((row) => row.id === history.sessions[0]!.id)?.session_file).toBe(oldFile);
  expect(readFileSync(oldFile, 'utf8')).toBe(corrupt);
});

test('reset cancels the current turn and queued prompts', async ({ bed, expect }) => {
  // Given a waiting turn and another turn queued behind it.
  bed.pi.configure({ turns: [holdForConfirmation('Old answer.')] });
  const { agent, session } = await createConversation(bed);
  await submitPrompt(bed, session.id, 'Old prompt.');
  await expect
    .poll(async () => (await snapshot(bed, session.id)).view.dialog)
    .toMatchObject({ id: 'hold' });
  await submitPrompt(bed, session.id, 'Do not replay.');

  // When the operator resets the session.
  const response = await bed.request(`/api/ui/agents/${agent.id}/reset-session`, {
    method: 'POST',
  });

  // Then both turns are cancelled and the standing conversation is empty.
  expect(response.status).toBe(204);
  expect(retainedData(bed, agent.id).turns.map((turn) => turn.status)).toEqual([
    'cancelled',
    'cancelled',
  ]);
  expect((await snapshot(bed, session.id)).view).toMatchObject({ messages: [], queued_turns: [] });
});
