import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { sessionFixture } from './sessionsFixture.ts';

test('archiving rejects raw mutations and queued admission without stopping admitted work', async () => {
  const fixture = sessionFixture();

  try {
    const { sessions, agents } = fixture;
    const session = await sessions.create();
    const active = sessions.submitTurn(session.id, 'archive:active', 'web', { message: 'wait' });

    await expect.poll(() => sessions.getTurn(active.id)?.status).toBe('running');

    const queued = sessions.submitTurn(session.id, 'archive:queued', 'automation', {
      message: 'Must not execute',
    });

    agents.archive(session.agent_id);

    await expect(
      sessions.command(session.id, { type: 'steer', message: 'Must not steer' }),
    ).rejects.toThrow('archived');
    await expect(
      sessions.command(session.id, { type: 'set_model', provider: 'test', modelId: 'fixture' }),
    ).rejects.toThrow('archived');
    expect(() =>
      sessions.submitTurn(session.id, 'archive:new', 'web', { message: 'No new work' }),
    ).toThrow('archived');
    expect(sessions.getTurn(active.id)?.status).toBe('running');
    expect((await sessions.command(session.id, { type: 'abort' })).success).toBe(true);
    expect((await sessions.waitTurn(queued.id)).status).toBe('failed');
    expect(sessions.getTurn(queued.id)?.error).toContain('archived');
    expect(
      readFileSync(join(fixture.root, 'prompts.jsonl'), 'utf8').trim().split('\n'),
    ).toHaveLength(1);

    await sessions.stop(session.id);

    expect(sessions.get(session.id)?.status).toBe('stopped');
  } finally {
    await fixture.close();
  }
});

test('an archived bot can finish an already admitted dialog and then stop', async () => {
  const fixture = sessionFixture();

  try {
    const { sessions, agents } = fixture;
    const session = await sessions.create();
    const turn = sessions.submitTurn(session.id, 'archive:dialog', 'web', { message: 'dialog' });

    await expect.poll(() => sessions.snapshot(session.id).view.dialog?.id).toBe('dialog1');

    agents.archive(session.agent_id);
    await sessions.respond(session.id, {
      type: 'extension_ui_response',
      id: 'dialog1',
      confirmed: true,
    });

    expect((await sessions.waitTurn(turn.id)).status).toBe('completed');

    await sessions.stop(session.id);

    expect(sessions.snapshot(session.id).view.messages).toHaveLength(2);
  } finally {
    await fixture.close();
  }
});
