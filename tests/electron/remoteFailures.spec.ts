import { expect, test, type ElectronApplication } from '@playwright/test';

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import tlsFixture from '../fixtures/remoteTls.json' with { type: 'json' };
import {
  connectionSettings,
  launchDesktop,
  saveConnection,
  selectWorkspace,
} from './desktopRemoteFixture.ts';

async function failConnection(running: Awaited<ReturnType<typeof launchDesktop>>, origin: string) {
  const { page } = running;
  const localOrigin = new URL(page.url()).origin;
  await connectionSettings(page);
  await saveConnection(page, 'Unavailable', origin);
  await page.getByRole('link', { name: 'Conversations', exact: true }).click();
  await selectWorkspace(page, 'Unavailable');
  await expect(page.getByRole('heading', { name: 'Desktop connections', exact: true })).toBeVisible(
    { timeout: 30_000 },
  );
  expect(new URL(page.url()).origin).toBe(localOrigin);
  expect(await page.evaluate(() => window.desktop?.workspaces.state())).toMatchObject({
    loadedId: 'local',
    local: true,
    pendingId: null,
    error: expect.stringContaining('Could not connect'),
  });
  expect((await page.evaluate(() => window.desktop?.connections.list()))?.activeId).toBe('local');
}

test('proxy HTTP errors recover in normal Local settings without a false saved selection', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piRemoteHttpFailure'));
  let app: ElectronApplication | undefined;
  try {
    const running = await launchDesktop(directory);
    app = running.app;
    await app.context().route('https://unavailable.example/**', (route) =>
      route.fulfill({
        status: 502,
        body: '<h1>Proxy unavailable</h1>',
        contentType: 'text/html',
      }),
    );
    await failConnection(running, 'https://unavailable.example');
    expect(app.windows()).toHaveLength(1);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('the native Workspace menu returns Local while a remote navigation is stalled', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piRemoteTimeout'));
  let app: ElectronApplication | undefined;
  try {
    const running = await launchDesktop(directory);
    app = running.app;
    const { page } = running;
    const localOrigin = new URL(page.url()).origin;
    await connectionSettings(page);
    await saveConnection(page, 'Slow', 'https://slow.example');
    await page.getByRole('link', { name: 'Conversations', exact: true }).click();
    await app.context().route('https://slow.example/**', () => {});
    await selectWorkspace(page, 'Slow');
    await app.evaluate(({ Menu }) => {
      const local = Menu.getApplicationMenu()
        ?.items.find((item) => item.label === 'Workspace')
        ?.submenu?.items.find((item) => item.label === 'Local');
      if (!local) throw new Error('No Local fallback menu item');
      local.click();
    });
    await expect(page.getByRole('combobox', { name: 'Workspace', exact: true })).toHaveValue(
      'local',
    );
    expect(new URL(page.url()).origin).toBe(localOrigin);
    await expect
      .poll(async () => await page.evaluate(() => window.desktop?.workspaces.state()))
      .toMatchObject({ loadedId: 'local', pendingId: null, error: null });
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('untrusted HTTPS certificates are rejected by the real desktop browser', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piRemoteCertificate'));
  let requests = 0;
  const server = createServer(tlsFixture, (_request, response) => {
    requests++;
    response.end('<h1>Untrusted server</h1>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No TLS fixture address');
  let app: ElectronApplication | undefined;
  try {
    const running = await launchDesktop(directory);
    app = running.app;
    await failConnection(running, `https://127.0.0.1:${address.port}`);
    expect(requests).toBe(0);
  } finally {
    await app?.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(directory, { recursive: true, force: true });
  }
});
