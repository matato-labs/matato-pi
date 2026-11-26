import type { BrowserContext } from 'playwright';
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

test('browser controls must initialize before use and failed initialization closes the sandbox', async () => {
  let closed = false;
  const context: Pick<BrowserContext, 'pages' | 'on' | 'browser'> = {
    pages: () => [],
    on: () => context as BrowserContext,
    browser: () => null,
  };
  vi.mocked(createSandboxBrowser).mockResolvedValueOnce({
    context: context as BrowserContext,
    close: async () => {
      closed = true;
    },
  });

  await expect(createManagedBrowser(() => {})).rejects.toThrow(
    /^Browser unavailable\. Could not initialize browser controls\. Check system Chromium compatibility with Playwright\.$/,
  );
  expect(closed).toBe(true);
});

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
    launch: () => createManagedBrowser(() => {}),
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
  await expect(service.close()).rejects.toThrow(/cleanup/);
  expect(service.metadata('one').status).toBe('uncertain');
  expect(service.metadata('two').status).toBe('uncertain');

  confirmed = true;
  await service.close();
  expect(service.metadata('one').status).toBe('ended');
  expect(service.metadata('two').status).toBe('ended');
});
