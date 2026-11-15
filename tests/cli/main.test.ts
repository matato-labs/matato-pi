import { existsSync } from 'node:fs';

import { onTestFinished } from 'vitest';

import type { Snapshot } from '../../src/shared/apiTypes.ts';
import { runCli } from '../support/cli.ts';
import { createConversation, expect, test } from '../support/fixtures.ts';

test.for<Array<string>>([[], ['--help'], ['-h'], ['help']])(
  'CLI %j prints usage without starting the backend',
  async (args) => {
    const cli = runCli(args, process.env);
    onTestFinished(() => cli.stop());

    const result = await cli.exited;

    expect(result.code).toBe(0);
    expect(cli.stdout).toContain('Usage: matato-pi backend [--tailscale]');
    expect(cli.stdout).not.toContain('listening on');
    expect(cli.stderr).toBe('');
  },
);

test.for<Array<string>>([['invalid'], ['backend', '--invalid'], ['backend', 'extra']])(
  'CLI %j rejects invalid arguments',
  async (args) => {
    const cli = runCli(args, process.env);
    onTestFinished(() => cli.stop());

    const result = await cli.exited;

    expect(result.code).toBe(1);
    expect(cli.stderr).toContain('Invalid command. Run matato-pi --help.');
    expect(cli.stdout).toBe('');
  },
);

test('CLI shutdown closes the listener and terminates an active Pi worker', async ({ bed }) => {
  bed.pi.configure({ turns: [{ hold: true }] });
  const { session } = await createConversation(bed);
  await bed.request(`/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 'Keep working.' },
  });
  await expect
    .poll(
      async () => (await bed.json<Snapshot>(`/api/ui/sessions/${session.id}/snapshot`)).view.status,
    )
    .toBe('working');
  const workers = bed.pi.records().filter((record) => record.type === 'start');
  expect(workers).toHaveLength(1);
  expect(bed.cli.stdout).toContain(`Matato Pi listening on ${bed.url}`);

  await bed.cli.stop();

  expect((await bed.cli.exited).code).toBe(0);
  for (const worker of workers) expect(() => process.kill(worker.pid, 0)).toThrow();
  await expect(
    fetch(`${bed.url}/api/ui/agents`, { signal: AbortSignal.timeout(1000) }),
  ).rejects.toThrow();
  await bed.close();
  expect(existsSync(bed.root)).toBe(false);
});

test('a forced CLI exit reports failure and removes an unowned test bed', async ({ bed }) => {
  expect(bed.pi.records()).toEqual([]);

  bed.cli.child.kill('SIGKILL');

  await expect(bed.close()).rejects.toThrow('CLI shutdown failed');
  expect(existsSync(bed.root)).toBe(false);
});
