import { fork } from 'node:child_process';
import { resolve } from 'node:path';

import { expect, test } from 'vitest';

import { sessionFixture } from './sessionsFixture.ts';

type WorkerMessage = { type: 'ready' } | { type: 'claimed'; id: string | null };

function claimProcess(path: string, id: string) {
  const child = fork(resolve('tests/fixtures/claimWorker.ts'), [path, id], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let readyResolve: () => void = () => {};
  const ready = new Promise<void>((resolveReady) => {
    readyResolve = resolveReady;
  });
  const result = new Promise<string | null>((resolveResult, reject) => {
    child.on('message', (message: WorkerMessage) => {
      if (message.type === 'ready') readyResolve();
      else resolveResult(message.id);
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code !== 0) reject(new Error(`Claim worker exited ${code}`));
    });
  });
  const exited = new Promise<void>((resolveExit, reject) =>
    child.on('exit', (code) =>
      code === 0 ? resolveExit() : reject(new Error(`Claim worker exited ${code}`)),
    ),
  );

  return { child, ready, result, exited };
}

test('independent processes racing durable claims admit exactly one turn per session', async () => {
  const fixture = sessionFixture({ autoStart: false });
  const workers: Array<ReturnType<typeof claimProcess>> = [];

  try {
    const session = await fixture.sessions.create({ start: false });

    for (const id of ['firstTurn', 'secondTurn'])
      fixture.repository.enqueue({
        id,
        session_id: session.id,
        source_key: id,
        source_kind: 'web',
        input: { message: id },
        status: 'queued',
        result: null,
        response: null,
        error: null,
        started_at: null,
        inserted_at: '2026-01-01T00:00:00.000000Z',
        updated_at: '2026-01-01T00:00:00.000000Z',
      });

    workers.push(
      claimProcess(fixture.database.sqlite.name, 'firstTurn'),
      claimProcess(fixture.database.sqlite.name, 'secondTurn'),
    );
    await Promise.all(workers.map((worker) => worker.ready));

    for (const worker of workers) worker.child.send('claim');

    const results = await Promise.all(workers.map((worker) => worker.result));

    expect(results.filter((id) => id !== null)).toHaveLength(1);
    expect(
      fixture.repository.turns(session.id).filter((turn) => turn.status === 'dispatching'),
    ).toHaveLength(1);
    expect(
      fixture.repository.turns(session.id).filter((turn) => turn.status === 'queued'),
    ).toHaveLength(1);

    await Promise.all(workers.map((worker) => worker.exited));
  } finally {
    for (const worker of workers) worker.child.kill('SIGKILL');

    await fixture.close();
  }
});
