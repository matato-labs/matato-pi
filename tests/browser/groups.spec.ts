import { expect, test } from '@playwright/test';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { GroupSnapshot } from '../../src/domain/groups/index.js';
import { createGroupsRepository } from '../../src/storage/groupsRepository.js';
import { startGroupApplication } from './groupApplication.js';

test('persistent groups address two bots, retain replies across restart, and archive without losing history', async ({
  page,
}) => {
  const directory = await mkdtemp(join(tmpdir(), 'piGroupsBrowser'));
  let backend = await startGroupApplication(directory);
  const consoleErrors: Array<string> = [];

  page.on('pageerror', (error) => consoleErrors.push(error.message));
  backend.services.agents.create({ name: 'Planner', instructions: 'Plan the requested work.' });
  backend.services.agents.create({ name: 'Reviewer', instructions: 'Review the requested work.' });

  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(backend.url);
    await page.getByRole('link', { name: 'Create group', exact: true }).click();
    await page.getByRole('textbox', { name: 'Group name', exact: true }).fill('Release planning');
    await page.getByRole('checkbox', { name: 'Planner', exact: true }).check();
    await page.getByRole('checkbox', { name: 'Reviewer', exact: true }).check();
    await page.getByRole('button', { name: 'Create group', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Release planning', exact: true }),
    ).toBeVisible();

    const message = page.getByRole('textbox', { name: 'Group message', exact: true });

    await message.fill('@Plan');
    await expect(page.getByRole('option', { name: 'Planner', exact: true })).toBeVisible();
    await message.press('Enter');
    await expect(
      page.getByRole('button', { name: 'Remove mention for Planner', exact: true }),
    ).toBeVisible();
    await message.pressSequentially('@Rev');
    await expect(page.getByRole('option', { name: 'Reviewer', exact: true })).toBeVisible();
    await message.press('Enter');
    await message.pressSequentially('Review the release checklist.');
    await page.getByRole('button', { name: 'Send group message', exact: true }).click();

    await expect(
      page.getByRole('article', { name: 'Message from Planner', exact: true }),
    ).toContainText('Fixture group reply: Reviewed the request');
    await expect(
      page.getByRole('article', { name: 'Message from Reviewer', exact: true }),
    ).toContainText('Fixture group reply: Reviewed the request');
    await expect(message).toHaveValue('');
    await expect(page.getByText('Planner: completed', { exact: true })).toBeVisible();
    await expect(page.getByText('Reviewer: completed', { exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('desktopGroup.png'), fullPage: true });

    const path = new URL(page.url()).pathname;
    const beforeResponse = await page.request.get(`${backend.url}/api/ui${path}`);
    const before = (await beforeResponse.json()) as GroupSnapshot;

    expect(before.messages.map((entry) => entry.role)).toEqual(['user', 'agent', 'agent']);
    expect(before.jobs.every((job) => job.turn_id && job.status === 'completed')).toBe(true);
    await backend.close();
    backend = await startGroupApplication(directory);
    await page.goto(`${backend.url}${path}`);
    await expect(
      page.getByRole('article', { name: 'Message from Reviewer', exact: true }),
    ).toBeVisible();

    const afterResponse = await page.request.get(`${backend.url}/api/ui${path}`);
    const after = (await afterResponse.json()) as GroupSnapshot;

    expect(after.messages).toEqual(before.messages);
    expect(after.jobs).toEqual(before.jobs);
    await page.getByRole('button', { name: 'Archive group', exact: true }).click();
    await expect(
      page.getByText('This group is archived. Restore it to send messages.', { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Group message', exact: true })).toBeDisabled();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Restore group', exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('archivedGroup.png'), fullPage: true });
    await page.getByRole('button', { name: 'Restore group', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Group message', exact: true })).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: test.info().outputPath('mobileGroup.png'), fullPage: true });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    expect(consoleErrors).toEqual([]);
  } finally {
    await backend.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('retained group history follows new replies near the bottom without moving a reader who scrolled up', async ({
  page,
}) => {
  const directory = await mkdtemp(join(tmpdir(), 'piGroupsScroll'));
  const backend = await startGroupApplication(directory);
  const first = backend.services.agents.create({ name: 'Planner' });
  const second = backend.services.agents.create({ name: 'Reviewer' });
  const group = backend.services.groups.create({
    name: 'Retained conversation',
    agent_ids: [first.id, second.id],
  });
  const repository = createGroupsRepository(backend.services.database);
  const append = (index: number, text = `Retained fixture reply ${index}`) =>
    repository.insertMessage({
      id: `retained-${index}`,
      group_id: group.id,
      role: 'agent',
      agent_id: first.id,
      author_name: first.name,
      text,
      reply_to_id: null,
      inserted_at: new Date().toISOString(),
    });

  try {
    for (let index = 0; index < 40; index++) append(index);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${backend.url}/groups/${group.id}`);
    const history = page.getByRole('region', { name: 'Group message history', exact: true });
    const gap = () =>
      history.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);

    await expect(history).toContainText('Retained fixture reply 39');
    await expect.poll(gap).toBeLessThan(1);
    await expect(page.getByRole('log', { name: 'Group messages', exact: true })).toHaveAttribute(
      'aria-live',
      'polite',
    );
    const position = await history.evaluate((node) => {
      node.scrollTop = node.scrollHeight - node.clientHeight - 96;
      node.dispatchEvent(new Event('scroll'));

      return node.scrollTop;
    });

    append(40, 'New reply while reading earlier messages');
    await expect(history).toContainText('New reply while reading earlier messages');
    expect(await history.evaluate((node) => node.scrollTop)).toBe(position);
    await history.evaluate((node) => {
      node.scrollTop = node.scrollHeight - node.clientHeight - 95;
      node.dispatchEvent(new Event('scroll'));
    });
    append(41, 'New reply while following the conversation');
    await expect(history).toContainText('New reply while following the conversation');
    await expect.poll(gap).toBeLessThan(1);
    await page.screenshot({ path: test.info().outputPath('longHistoryGroup.png'), fullPage: true });
  } finally {
    await backend.close();
    await rm(directory, { recursive: true, force: true });
  }
});
