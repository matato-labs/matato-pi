import {
  expect,
  test as base,
  type Electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import Database from 'better-sqlite3';

import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { desktopEnvironment } from './desktopEnvironment.ts';
import type { Snapshot } from '../../src/ui/apiTypes.ts';

type Desktop = {
  directory: string;
  app: ElectronApplication;
  page: Page;
  restart(): Promise<void>;
};
type SavedTurn = { message: string; status: string; error: string | null };

async function launch(directory: string, launcher: Electron) {
  const executablePath = process.env.MATATO_PI_ELECTRON_PATH;

  if (!executablePath)
    throw new Error('Set MATATO_PI_ELECTRON_PATH to the packaged native executable');

  const env = await desktopEnvironment(directory);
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

/** Seed legacy archived data; archiving is no longer a user action. */
export function seedArchivedBot(desktop: Desktop, id: number) {
  const database = new Database(
    join(desktop.directory, '.config', 'matato-pi-dev', 'matato-pi.sqlite3'),
    { fileMustExist: true },
  );

  try {
    expect(
      database
        .prepare('UPDATE agents SET archived_at = ? WHERE id = ?')
        .run(new Date().toISOString(), id).changes,
    ).toBe(1);
  } finally {
    database.close();
  }
}

/**
 * Opens or creates the parity conversation without starting Pi.
 * @param page - Desktop window page.
 * @returns A promise that resolves after the conversation controls are verified.
 */
export async function openConversation(page: Page) {
  if (!new URL(page.url()).pathname.startsWith('/sessions/')) {
    await page
      .getByRole('navigation', { name: 'Bots', exact: true })
      .getByRole('link', { name: 'Create a bot', exact: true })
      .click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Parity Agent');
    await page.getByRole('button', { name: 'Save bot', exact: true }).click();
  }

  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();

  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New session', exact: true })).toHaveCount(0);
  await expect(page.locator('#connection-status')).toHaveCount(0);
}

/**
 * Submits a prompt and verifies that the composer clears.
 * @param page - Desktop window page.
 * @param message - Prompt text.
 * @returns A promise that resolves after submission.
 */
export async function sendPrompt(page: Page, message: string) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(message);
  await page.getByRole('button', { name: /^(Send|Queue)$/ }).click();

  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('');
}

/**
 * Reads the current conversation snapshot through the UI API.
 * @param page - Desktop window page.
 * @returns The conversation snapshot.
 */
export async function snapshot(page: Page): Promise<Snapshot> {
  const response = await page.request.get(
    new URL(`/api/ui${new URL(page.url()).pathname}/snapshot`, page.url()).href,
  );

  expect(response.ok()).toBe(true);

  return response.json() as Promise<Snapshot>;
}

/**
 * Reads persisted turns without changing the desktop database.
 * @param desktop - Desktop fixture with its isolated data directory.
 * @returns Saved turns in insertion order.
 */
export function savedTurns(desktop: Desktop): Array<SavedTurn> {
  const database = new Database(
    join(desktop.directory, '.config', 'matato-pi-dev', 'matato-pi.sqlite3'),
    {
      readonly: true,
      fileMustExist: true,
    },
  );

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

/** Read retained bot and conversation data directly, bypassing normal API visibility. */
export function retainedBot(desktop: Desktop, id: number) {
  const database = new Database(
    join(desktop.directory, '.config', 'matato-pi-dev', 'matato-pi.sqlite3'),
    { readonly: true, fileMustExist: true },
  );

  try {
    const bot = database
      .prepare<[number], { deleted_at: string | null }>(
        'SELECT deleted_at FROM agents WHERE id = ?',
      )
      .get(id);
    const session = database
      .prepare<[number], { id: string; session_file: string }>(
        'SELECT id, session_file FROM remote_sessions WHERE agent_id = ?',
      )
      .get(id);

    expect(bot).toBeDefined();
    expect(session).toBeDefined();

    const automations = database
      .prepare<[number], { id: number; job_name: string; enabled: number; user_prompt: string }>(
        'SELECT id, job_name, enabled, user_prompt FROM automations WHERE agent_id = ? ORDER BY id',
      )
      .all(id);

    return {
      ...bot!,
      ...session!,
      transcript: readFileSync(session!.session_file, 'utf8'),
      automations,
    };
  } finally {
    database.close();
  }
}

/**
 * Verifies that an element is visible, reachable, and not horizontally clipped.
 * @param page - Desktop window page.
 * @param selector - Element selector.
 * @returns A promise that resolves when all layout checks pass.
 */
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

/**
 * Measures the transcript distance from its bottom edge.
 * @param page - Desktop window page.
 * @returns The remaining scroll distance in pixels.
 */
export async function scrollGap(page: Page) {
  return page
    .locator('#transcript')
    .evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
}

/**
 * Scrolls the transcript to a specified distance above its bottom.
 * @param page - Desktop window page.
 * @param gap - Target distance from the bottom in pixels.
 * @returns The resulting scroll position after the scroll event.
 */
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
