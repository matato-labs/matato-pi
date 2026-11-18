import { stat } from 'node:fs/promises';
import { dirname } from 'node:path';

import { expect, test, vi } from 'vitest';

import { createManagedBrowser } from '../../src/browser/managedBrowser.ts';
import { createSandboxBrowser } from '../../src/browser/sandboxBrowser.ts';
import { BrowserLaunchFailure, BrowserService } from '../../src/domain/browser/index.ts';
import type { Session } from '../../src/domain/sessions/index.ts';

vi.mock('../../src/browser/sandboxBrowser.ts', () => ({ createSandboxBrowser: vi.fn() }));

const session: Session = {
  id: 'one',
  name: 'Fixture',
  agent_id: 1,
  source: 'web',
  status: 'idle',
  session_file: null,
  pi_session_id: null,
  pinned_at: null,
  archived_at: null,
  last_activity_at: null,
  created_at: '',
  updated_at: '',
};

test('failed launcher cleanup stays owned through the managed adapter and service until a later shutdown succeeds', async ({
  onTestFinished,
}) => {
  let confirmed = false;
  const launcher = vi.mocked(createSandboxBrowser).mockImplementation(async () => {
    throw new BrowserLaunchFailure(async () => {
      if (!confirmed) throw new Error('Fixture ownership fencing failed');
    });
  });
  const service = new BrowserService({
    workspaceId: 'fixture',
    now: Date.now,
    secret: () => crypto.randomUUID(),
    launch: () => createManagedBrowser(['127.0.0.1'], () => {}),
  });
  onTestFinished(async () => {
    confirmed = true;
    await service.close();
    launcher.mockReset();
  });
  for (const id of ['one', 'two', 'three']) service.track({ ...session, id }, id);

  await expect(service.bot('one', 'one', { type: 'list' })).rejects.toThrow(/unavailable/);
  await expect(service.bot('two', 'two', { type: 'list' })).rejects.toThrow(/unavailable/);
  await expect(service.bot('three', 'three', { type: 'list' })).rejects.toThrow(/capacity/);
  const sockets = launcher.mock.calls.map(([options]) => options.gatewaySocket);
  expect(sockets).toHaveLength(2);
  for (const socket of sockets) {
    expect((await stat(dirname(socket))).isDirectory()).toBe(true);
    await expect(stat(socket)).rejects.toMatchObject({ code: 'ENOENT' });
  }
  await expect(service.close()).rejects.toThrow(/cleanup/);
  expect(service.metadata('one').status).toBe('uncertain');
  expect(service.metadata('two').status).toBe('uncertain');

  confirmed = true;
  await service.close();
  for (const socket of sockets)
    await expect(stat(dirname(socket))).rejects.toMatchObject({ code: 'ENOENT' });
});
