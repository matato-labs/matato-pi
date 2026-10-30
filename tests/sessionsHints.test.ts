import { expect, test } from 'vitest';
import { sessionFixture } from './sessionsFixture.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentProfile, SessionNotification } from '../src/domain/sessions/index.js';

test('editor/title hints survive overflow resynchronization with stable editor identity', async () => {
  const fixture = sessionFixture();
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const session = await fixture.sessions.createGeneral();
    const notifications: Array<SessionNotification> = [];
    const unsubscribe = fixture.sessions.subscribe(session.id, async (notification) => {
      notifications.push(notification);
      await blocked;
    });
    const turn = fixture.sessions.submitTurn(session.id, 'hintOverflow', 'test', { message: 'hints' });
    await fixture.sessions.waitTurn(turn.id);
    const snapshot = fixture.sessions.snapshot(session.id);
    expect(snapshot.view.editor_text?.text).toBe('draft 159');
    expect(snapshot.view.editor_text?.id).toMatch(/\d+:editor159/);
    expect(snapshot.view.title).toBe('Fixture title');
    release();
    await expect.poll(() => notifications.some((item) => item.update.type === 'resync')).toBe(true);
    expect(fixture.sessions.snapshot(session.id).view.editor_text?.id).toBe(snapshot.view.editor_text?.id);
    unsubscribe();
  } finally {
    release();
    await fixture.close();
  }
});

test('pre-admission web failure retains draft and error without dispatching or replaying', async () => {
  const profile: AgentProfile = {
    id: 1,
    name: 'Agent',
    instructions: '',
    model: null,
    thinking_level: 'off',
    archived_at: null,
  };
  const fixture = sessionFixture({ getAgent: () => profile });
  try {
    fixture.database.sqlite.exec(
      "INSERT INTO agents(id,name,inserted_at,updated_at) VALUES(1,'Agent','2026-01-01','2026-01-01')",
    );
    const session = await fixture.sessions.createForAgent(1);
    await fixture.sessions.stop(session.id);
    profile.archived_at = new Date().toISOString();
    const turn = fixture.sessions.submitTurn(session.id, 'coldFailure', 'web', { message: 'Keep my draft' });
    expect((await fixture.sessions.waitTurn(turn.id)).status).toBe('failed');
    const snapshot = fixture.sessions.snapshot(session.id);
    expect(snapshot.view.error).toBe('Agent is archived or missing');
    expect(snapshot.view.editor_text?.text).toBe('Keep my draft');
    expect(snapshot.view.editor_text?.id).toMatch(new RegExp(`\\d+:${turn.id}`));
    expect(existsSync(join(fixture.root, 'prompts.jsonl'))).toBe(false);
    expect(() => fixture.sessions.retryTurn(turn.id)).toThrow('Only explicitly rejected');
  } finally {
    await fixture.close();
  }
});
