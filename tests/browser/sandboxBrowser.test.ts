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
const privateError = 'https://user:secret@example.invalid /private/profile raw launch error';

beforeEach(() => {
  const uid = vi.spyOn(process, 'getuid').mockReturnValue(1000);
  return () => uid.mockRestore();
});

function chromiumFixture(status = sandboxStatus) {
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
    setDefaultTimeout: () => {},
    setDefaultNavigationTimeout: () => {},
    on: () => {},
    close: vi.fn(async () => {}),
  };
  launch.mockReset().mockResolvedValue(context);
  return { context, url: () => url };
}

test('opens a verified sandbox without enabling CPU-based 3D rendering', async () => {
  const fixture = chromiumFixture();
  const browser = await createSandboxBrowser();
  onTestFinished(() => browser.close());

  expect(browser.context).toBe(fixture.context);
  expect(fixture.url()).toBe('about:blank');
  expect(launch.mock.calls[0]?.[1]).toMatchObject({
    chromiumSandbox: true,
    ignoreDefaultArgs: expect.arrayContaining(['--enable-unsafe-swiftshader']),
    args: expect.arrayContaining(['--disable-gpu', '--disable-software-rasterizer']),
  });
});

test.each(sandboxStatus.split('\n'))('rejects a browser without %s', async (line) => {
  const { context } = chromiumFixture(sandboxStatus.replace(line, ''));

  await expect(createSandboxBrowser()).rejects.toThrow(/sandbox verification failed/);

  expect(context.close).toHaveBeenCalledOnce();
});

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
