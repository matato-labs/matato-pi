import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { expect, test, vi } from 'vitest';

import { CompanionPool } from '../../src/browser/companionPool.ts';
import { createManagedBrowser } from '../../src/browser/managedBrowser.ts';
import type { BrowserDriver } from '../../src/domain/browser/index.ts';
import type { BrowserFrame } from '../../src/shared/browser.ts';

async function observeSharedTab(driver: BrowserDriver): Promise<void> {
  const result = await driver.call('browser_navigate', { url: 'https://same-tab.invalid/' });
  expect(JSON.stringify(result)).toContain('textbox');
  const [tab] = await driver.tabs();
  expect(tab).toMatchObject({ title: 'Shared browser', botSelected: true });

  for (const action of ['down', 'up'] as const) {
    await driver.input(tab!.targetId, { kind: 'pointer', action, button: 'left', x: 200, y: 140 });
  }
  await driver.input(tab!.targetId, { kind: 'text', text: 'Typed in the viewer' });
  const snapshot = await driver.call('browser_snapshot', {});
  expect(JSON.stringify(snapshot)).toContain('Typed in the viewer');

  type Captured = Pick<BrowserFrame, 'targetId' | 'jpeg'>;
  let show = (_frame: Captured) => {};
  const received = new Promise<Captured>((resolve) => {
    show = resolve;
  });
  await driver.capture([tab!.targetId], show);
  const frame = await received;
  expect(frame.targetId).toBe(tab!.targetId);
  const jpeg = Buffer.from(frame.jpeg, 'base64');
  expect([...jpeg.subarray(0, 3)]).toEqual([255, 216, 255]);
  if (process.env.MATATO_TEST_BROWSER_FRAME)
    await writeFile(process.env.MATATO_TEST_BROWSER_FRAME, jpeg);
}

async function checkNetwork(driver: BrowserDriver): Promise<void> {
  const host = 'workspace-preview';
  const address = (await lookup(host, { family: 4 })).address;
  const internal = createServer((_req, reply) => {
    reply.writeHead(200, { 'Content-Type': 'text/html' });
    reply.end('<title>Workspace preview</title><h1>Preview on a private bridge</h1>');
  });
  internal.listen(8087, address);
  await once(internal, 'listening');
  try {
    const page = await driver.call('browser_navigate', { url: 'http://' + host + ':8087/' });
    expect(JSON.stringify(page)).toContain('Preview on a private bridge');
  } finally {
    internal.close();
  }

  if (process.env.MATATO_TEST_PUBLIC_WEB === '1') {
    const publicPage = await driver.call('browser_navigate', { url: 'https://example.com/' });
    expect(JSON.stringify(publicPage)).toContain('Example Domain');
  }
}

// Run in a disposable server container on the Compose control network with both workers.
// The isolated page fixture supplies HTML, not a mock browser, MCP result, CDP target or frame.
test.skipIf(process.env.MATATO_TEST_BROWSER_COMPANION !== '1')(
  'MCP and viewer input share a sandboxed Docker tab and a fresh lease has no previous page',
  async ({ onTestFinished }) => {
    const pool = new CompanionPool();
    onTestFinished(() => pool.close());
    // Occupy the other slot so the next generation must reuse the released worker.
    const otherOwner = await pool.launch();
    onTestFinished(() => otherOwner.close());

    // Simulate a connected Chromium that never answers the first page request.
    const contextPrototype: typeof otherOwner.context = Object.getPrototypeOf(otherOwner.context);
    const firstPage = vi
      .spyOn(contextPrototype, 'newPage')
      .mockImplementationOnce(() => new Promise<never>(() => {}));
    try {
      await expect(pool.launch()).rejects.toThrow(/initialize browser controls/);
    } finally {
      firstPage.mockRestore();
    }

    const driver = await createManagedBrowser(
      () => {},
      async () => {
        const sandbox = await pool.launch();
        await sandbox.context.route('https://same-tab.invalid/', (route) =>
          route.fulfill({
            contentType: 'text/html',
            body: '<title>Shared browser</title><style>body{background:#e8f4ec;padding:35px;font:24px sans-serif}label{position:absolute;top:125px;left:40px}input{font:inherit}</style><h1>Shared browser</h1><label>Reply <input></label>',
          }),
        );
        return sandbox;
      },
    );
    try {
      await observeSharedTab(driver);
    } finally {
      await driver.close();
    }

    const next = await createManagedBrowser(
      () => {},
      () => pool.launch(),
    );
    try {
      expect((await next.tabs()).map((tab) => tab.url)).toEqual(['about:blank']);
      await checkNetwork(next);
    } finally {
      await next.close();
    }
  },
  45_000,
);
