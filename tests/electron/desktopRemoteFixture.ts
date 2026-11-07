import { _electron as electron, expect, type Page } from '@playwright/test';

import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { desktopEnvironment } from './desktopEnvironment.ts';

export async function launchDesktop(directory: string) {
  const packaged = process.env.MATATO_PI_ELECTRON_PATH;
  const app = await electron.launch({
    executablePath: packaged ?? (createRequire(import.meta.url)('electron') as string),
    args: packaged ? [] : [resolve('.')],
    env: await desktopEnvironment(directory),
  });
  try {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    });
    const page = await app.firstWindow();
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:/);
    await expect(
      page
        .getByRole('link', { name: 'Desktop connections', exact: true })
        .or(page.getByRole('combobox', { name: 'Workspace' })),
    ).toBeVisible();
    return { app, page };
  } catch (error) {
    await app.close();
    throw error;
  }
}

export async function connectionSettings(page: Page) {
  await page.goto(`${new URL(page.url()).origin}/settings?section=connections`);
  await expect(
    page.getByRole('heading', { name: 'Desktop connections', exact: true }),
  ).toBeVisible();
}

export async function saveConnection(page: Page, name: string, origin: string) {
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await page.getByLabel('Server URL', { exact: false }).fill(origin);
  await page.getByRole('button', { name: 'Save connection', exact: true }).click();
  await expect(page.getByRole('button', { name: `Edit ${name}`, exact: true })).toBeVisible();
}

export async function selectWorkspace(page: Page, name: string) {
  await page
    .getByRole('combobox', { name: 'Workspace', exact: true })
    .selectOption({ label: name });
}
