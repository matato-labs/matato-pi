import {
  expect,
  test as base,
  type Electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/ui/api.js';

type Desktop = {
  directory: string;
  app: ElectronApplication;
  page: Page;
  restart(): Promise<void>;
};
type SavedTurn = { message: string; status: string; error: string | null };

async function launch(directory: string, launcher: Electron) {
  const executablePath = process.env.PI_BOT_ELECTRON_PATH;
  if (!executablePath)
    throw new Error('Set PI_BOT_ELECTRON_PATH to the packaged native executable');
  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    HOME: directory,
    XDG_CONFIG_HOME: join(directory, 'config'),
    XDG_CACHE_HOME: join(directory, 'cache'),
    PORT: '0',
    PI_BOT_CONFIG: directory,
    PI_CODING_AGENT_SESSION_DIR: join(directory, 'sessions'),
    PI_BOT_EXECUTABLE: resolve('tests/fixtures/piRpc.mjs'),
    PI_BOT_SECRETS_KEY: '',
    OTEL_ENDPOINT: '',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launcher.launch({ executablePath, args: [], env });
  try {
    const page = await app.firstWindow();
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:/);
    return { app, page };
  } catch (error) {
    await app.close();
    throw error;
  }
}

export const test = base.extend<{ desktop: Desktop }>({
  desktop: async ({ playwright }, use) => {
    const directory = await mkdtemp(join(tmpdir(), 'piParity'));
    let running: Awaited<ReturnType<typeof launch>> | undefined;
    try {
      running = await launch(directory, playwright._electron);
      const desktop: Desktop = {
        ...running,
        directory,
        async restart() {
          await running!.app.close();
          running = undefined;
          running = await launch(directory, playwright._electron);
          desktop.app = running.app;
          desktop.page = running.page;
        },
      };
      await use(desktop);
    } finally {
      await running?.app.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
});
export { expect };

export async function openConversation(page: Page) {
  if (!new URL(page.url()).pathname.startsWith('/sessions/')) {
    await page
      .getByRole('navigation', { name: 'Agents', exact: true })
      .getByRole('link', { name: 'Create agent', exact: true })
      .click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Parity Agent');
    await page.getByRole('button', { name: 'Save agent', exact: true }).click();
  }
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New session', exact: true })).toHaveCount(0);
  await expect(page.locator('#connection-status')).toHaveCount(0);
}
export async function sendPrompt(page: Page, message: string) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(message);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('');
}
export async function snapshot(page: Page): Promise<Snapshot> {
  const response = await page.request.get(
    new URL(`/api/ui${new URL(page.url()).pathname}/snapshot`, page.url()).href,
  );
  expect(response.ok()).toBe(true);
  return response.json() as Promise<Snapshot>;
}
export function savedTurns(desktop: Desktop): Array<SavedTurn> {
  const database = new Database(join(desktop.directory, 'pi-bot.sqlite3'), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    return database
      .prepare<[], SavedTurn>(
        "SELECT json_extract(input, '$.message') AS message, status, error FROM session_turns ORDER BY rowid",
      )
      .all();
  } finally {
    database.close();
  }
}
export async function expectUnclipped(page: Page, selector: string) {
  const element = page.locator(selector);
  await expect(element).toBeVisible();
  await expect
    .poll(
      () =>
        element.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return {
            withinViewport:
              rect.left >= 0 &&
              rect.top >= 0 &&
              rect.right <= window.innerWidth &&
              rect.bottom <= window.innerHeight,
            reachable: hit !== null && node.contains(hit),
            clipped: node.scrollWidth > node.clientWidth + 1,
          };
        }),
      { message: selector },
    )
    .toEqual({ withinViewport: true, reachable: true, clipped: false });
}
export async function scrollGap(page: Page) {
  return page
    .locator('#transcript')
    .evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
}
export async function scrollFromBottom(page: Page, gap: number) {
  return page.locator('#transcript').evaluate(
    (node, distance) =>
      new Promise<number>((resolve) => {
        node.addEventListener('scroll', () => resolve(node.scrollTop), { once: true });
        node.scrollTop = node.scrollHeight - node.clientHeight - distance;
      }),
    gap,
  );
}
