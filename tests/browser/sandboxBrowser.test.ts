import { access } from 'node:fs/promises';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';

import { createSandboxBrowser } from '../../src/browser/sandboxBrowser.ts';

const launch = vi.hoisted(() => vi.fn());
vi.mock('playwright', () => ({ chromium: { launchPersistentContext: launch } }));
type FileSystem = typeof import('node:fs/promises');
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<FileSystem>();
  return {
    ...fs,
    access: vi.fn(),
    readlink: async (path: string) => (path === '/bin' ? 'usr/bin' : 'usr/lib'),
  };
});
vi.mock(import('node:os'), async (original) => ({
  ...(await original()),
  platform: () => 'linux',
}));

const sandboxStatus = [
  'Layer 1 Sandbox\tNamespace',
  'PID namespaces\tYes',
  'Network namespaces\tYes',
  'Seccomp-BPF sandbox\tYes',
].join('\n');
const verified = 'Chrome/158.0.8127.88';
const privateError = 'https://user:secret@example.invalid /private/profile raw launch error';

beforeEach(() => {
  const uid = vi.spyOn(process, 'getuid').mockReturnValue(1000);
  return () => uid.mockRestore();
});

function chromiumFixture(product: string, status = sandboxStatus) {
  let url = 'about:blank';
  const page = {
    goto: async (next: string) => {
      url = next;
    },
    getByText: () => ({ waitFor: async () => {} }),
    locator: () => ({ innerText: async () => status }),
  };
  const context = {
    pages: () => [page],
    newCDPSession: async () => ({
      send: async () => ({ product }),
      detach: async () => {},
    }),
    setDefaultTimeout: () => {},
    setDefaultNavigationTimeout: () => {},
    on: () => {},
    close: vi.fn(async () => {}),
  };
  launch.mockReset().mockResolvedValue(context);
  return { context, url: () => url };
}

test.each([verified, 'Chrome/155.0.8086.37'])(
  'accepts supported CDP identity %s with a verified sandbox',
  async (product) => {
    const fixture = chromiumFixture(product);
    const browser = await createSandboxBrowser();
    onTestFinished(() => browser.close());

    expect(browser.context).toBe(fixture.context);
    expect(fixture.url()).toBe('about:blank');
    expect(launch.mock.calls[0]?.[1]).toMatchObject({ chromiumSandbox: true });
  },
);

test.each([
  'Chrome/158.0.8127.89',
  'Chrome/159.0.8127.88',
  'Chrome/155.not-a-version',
  `${verified} extra`,
])('rejects unverified CDP identity %s and closes its context', async (product) => {
  const { context } = chromiumFixture(product);

  await expect(createSandboxBrowser()).rejects.toThrow(/supported system Chromium build/);

  expect(context.close).toHaveBeenCalledOnce();
});

test.each(sandboxStatus.split('\n'))(
  'rejects an otherwise supported browser without %s',
  async (line) => {
    const { context } = chromiumFixture(verified, sandboxStatus.replace(line, ''));

    await expect(createSandboxBrowser()).rejects.toThrow(/sandbox verification failed/);

    expect(context.close).toHaveBeenCalledOnce();
  },
);

test('rejects missing host prerequisites without attempting launch', async () => {
  launch.mockReset();
  vi.mocked(access).mockRejectedValueOnce(new Error(privateError));

  await expect(createSandboxBrowser()).rejects.toThrow(/Use non-root Linux with user namespaces/);
  expect(launch).not.toHaveBeenCalled();
});

test('sanitizes a launch failure and tries neither a retry nor a fallback', async () => {
  launch.mockReset().mockRejectedValue(new Error(privateError));

  await expect(createSandboxBrowser()).rejects.toThrow(
    /^Browser unavailable\. Check that the host permits Bubblewrap and nested Chromium sandbox startup\.$/,
  );
  expect(launch).toHaveBeenCalledOnce();
});
