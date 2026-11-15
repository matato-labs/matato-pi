import { readFileSync } from 'node:fs';

import { holdForConfirmation } from '../../support/bots/fixtures.ts';
import { test } from '../../support/sessions/domainFixture.ts';

// Bot archiving is a domain operation; the HTTP API has no archive-bot route.
test('archiving an active bot rejects new work but lets its admitted dialog finish', async ({
  domain: { agents, sessions, mock },
  expect,
}) => {
  // Given an admitted dialog and a durable follow-up behind it.
  mock.configure({ turns: [holdForConfirmation('The admitted answer is complete.')] });
  const agent = agents.create({ name: 'Travel planner' });
  const session = await sessions.createForAgent(agent.id);
  const active = sessions.submitTurn(session.id, 'archive:active', 'web', { message: 'Hold.' });
  await expect.poll(() => sessions.snapshot(session.id).view.dialog?.id).toBe('hold');
  const queued = sessions.submitTurn(session.id, 'archive:queued', 'automation', {
    message: 'Never dispatch this queued work.',
  });
  const file = sessions.get(session.id)!.session_file!;
  const prefix = readFileSync(file, 'utf8');

  // When the bot is archived, prompt admission and raw configuration mutations are fenced.
  const archived = agents.archive(agent.id);
  expect(archived.archived_at).not.toBeNull();
  expect(sessions.getTurn(active.id)?.status).toBe('waiting');
  expect(sessions.getTurn(queued.id)?.status).toBe('queued');
  expect(readFileSync(file, 'utf8')).toBe(prefix);
  expect(() =>
    sessions.submitTurn(session.id, 'archive:new', 'web', { message: 'Reject this.' }),
  ).toThrow('archived');
  await expect(
    sessions.command(session.id, { type: 'steer', message: 'Reject this steer.' }),
  ).rejects.toThrow('archived');
  await expect(
    sessions.command(session.id, { type: 'set_model', provider: 'mock', modelId: 'other' }),
  ).rejects.toThrow('archived');

  // Then the existing dialog can finish, but the queued work fails before reaching Pi.
  await sessions.respond(session.id, {
    type: 'extension_ui_response',
    id: 'hold',
    confirmed: true,
  });
  expect((await sessions.waitTurn(active.id)).status).toBe('completed');
  expect(await sessions.waitTurn(queued.id)).toMatchObject({
    status: 'failed',
    error: expect.stringContaining('archived'),
  });
  expect(mock.commands().filter((command) => command.type === 'prompt')).toEqual([
    expect.objectContaining({ message: expect.stringContaining('Hold.') }),
  ]);
  expect(
    mock.commands().some((command) => command.type === 'steer' || command.type === 'set_model'),
  ).toBe(false);
  expect(sessions.snapshot(session.id).view.messages).toHaveLength(2);
  const transcript = readFileSync(file, 'utf8');
  expect(transcript.startsWith(prefix)).toBe(true);
  expect(transcript).toContain('The admitted answer is complete.');
  expect(transcript).not.toContain('Never dispatch');

  await sessions.stop(session.id);
  expect(mock.runningPids()).toEqual([]);
  expect(sessions.get(session.id)).toMatchObject({ status: 'stopped', session_file: file });
  await expect(sessions.open(session.id)).rejects.toThrow('archived');
  expect(readFileSync(file, 'utf8')).toBe(transcript);
  expect(sessions.snapshot(session.id).view.messages).toHaveLength(2);
});
