import { expect, test, vi } from 'vitest';

import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { createSessions, type RpcCommand } from '../src/domain/sessions/index.ts';
import { sessionFixture } from './sessionsFixture.ts';

function appendLargeHistory(file: string) {
  const last = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1)!) as {
    id: string;
  };
  let parentId = last.id;

  for (let index = 0; index < 680; index++) {
    const id = `assistant-${index}`;

    appendFileSync(
      file,
      JSON.stringify({
        type: 'message',
        id,
        parentId,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: `${index}:` + 'x'.repeat(50_000) }],
          stopReason: 'stop',
        },
      }) + '\n',
    );
    parentId = id;
  }
}

function restartSessions(fixture: ReturnType<typeof sessionFixture>) {
  const requested = vi.fn<(command: RpcCommand) => void>();
  const restarted = createSessions({
    repository: fixture.repository,
    transcripts: fixture.transcripts,
    pi: {
      ...fixture.pi,
      start: (options) => {
        const runtime = fixture.pi.start(options);

        return {
          ...runtime,
          request: (command) => {
            requested(command);

            return runtime.request(command);
          },
        };
      },
    },
    getAgent: (id) => fixture.agents.get(id),
    resolveSettings: () => ({ model: null, thinkingLevel: 'off' }),
    autoStart: false,
  });

  return { restarted, requested };
}

test('a permanent session with 680 large assistant messages resumes through fixture Pi without requesting history or replaying completed turns', async () => {
  const fixture = sessionFixture();
  let restarted: ReturnType<typeof createSessions> | undefined;

  try {
    const session = await fixture.sessions.create();
    const turn = fixture.sessions.submitTurn(session.id, 'before-restart', 'web', {
      message: 'done',
    });

    expect((await fixture.sessions.waitTurn(turn.id)).status).toBe('completed');

    await fixture.sessions.close();

    const file = session.session_file!;

    appendLargeHistory(file);

    const before = statSync(file);
    const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex');
    const unchanged = digest();

    expect(before.size).toBeGreaterThan(33_554_432);

    const prompts = join(fixture.root, 'prompts.jsonl');
    const sent = readFileSync(prompts, 'utf8');
    const tracked = restartSessions(fixture);
    const { requested } = tracked;

    restarted = tracked.restarted;

    expect(await restarted.createForAgent(session.agent_id, { start: false })).toMatchObject({
      id: session.id,
      session_file: file,
      pi_session_id: session.pi_session_id,
    });

    const offline = restarted.snapshot(session.id).view;

    expect(offline.messages).toHaveLength(682);
    expect(offline.messages[0]?.content).toBe('done');
    expect(offline.messages[2]?.content).toEqual([
      { type: 'text', text: '0:' + 'x'.repeat(23_998) },
    ]);
    expect(offline.messages.at(-1)?.content).toEqual([
      { type: 'text', text: '679:' + 'x'.repeat(23_996) },
    ]);

    const read = vi.spyOn(fixture.transcripts, 'read');
    const opened = await restarted.open(session.id);

    expect(read).toHaveBeenCalledTimes(1);
    expect(requested.mock.calls.map(([command]) => command.type)).toEqual([
      'get_state',
      'get_commands',
    ]);
    expect(opened.view.messages).toEqual(offline.messages);
    expect(opened.view.session_id).toBe(session.pi_session_id);
    expect(opened.view.session_file).toBe(file);
    expect(restarted.submitTurn(session.id, 'before-restart', 'web', { message: 'done' }).id).toBe(
      turn.id,
    );
    expect((await restarted.waitTurn(turn.id)).status).toBe('completed');

    await restarted.stop(session.id);

    expect(readFileSync(prompts, 'utf8')).toBe(sent);
    expect(statSync(file)).toMatchObject({
      size: before.size,
      mtimeMs: before.mtimeMs,
      ino: before.ino,
    });
    expect(digest()).toBe(unchanged);
    expect(restarted.snapshot(session.id).view.messages).toEqual(offline.messages);

    restarted.start();

    const next = restarted.submitTurn(session.id, 'after-restart', 'web', { message: 'done' });

    expect((await restarted.waitTurn(next.id)).status).toBe('completed');
    expect(restarted.snapshot(session.id).view.messages).toHaveLength(684);
    expect(requested.mock.calls.some(([command]) => command.type === 'get_messages')).toBe(false);
    expect(readFileSync(prompts, 'utf8').trim().split('\n')).toHaveLength(2);
    expect(restarted.list()).toHaveLength(1);
    expect(restarted.get(session.id)).toMatchObject({
      session_file: file,
      pi_session_id: session.pi_session_id,
    });
  } finally {
    await restarted?.close();
    await fixture.close();
  }
});
