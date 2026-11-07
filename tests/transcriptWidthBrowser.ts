import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

import { themeBrowserFixture } from './themeBrowserFixture.js';

const output = 'docs/screenshots';
const message = [
  '## Response width check',
  'This synthetic conversation checks readable prose and a long code line. The agent response must use the full message column while the user message stays capped.',
  '```ts\nconst report = "' + 'synthetic-layout-data-'.repeat(12) + '";\n```',
].join('\n\n');
const backend = await themeBrowserFixture();
const browser = await chromium.launch({ executablePath: '/usr/bin/brave', headless: true });
const errors: Array<string> = [];

try {
  await mkdir(output, { recursive: true });
  const agent = backend.services.agents.create({
    name: 'Response width check',
    instructions: 'Synthetic layout verification only.',
  });
  const session = await backend.services.sessions.createForAgent(agent.id);
  const turn = backend.services.sessions.submitTurn(session.id, 'response-width', 'web', {
    message,
  });
  await backend.services.sessions.waitTurn(turn.id);
  const page = await browser.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });

  for (const [name, width, height] of [
    ['Desktop', 1440, 1000],
    ['Mobile', 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(`${backend.url}/sessions/${session.id}`);
    const articles = page.getByRole('log').getByRole('article');
    await expect(articles).toHaveCount(2);
    await expect(articles.last()).toContainText('Fixture reply:');
    await page.evaluate(() => document.fonts.ready);
    const widths = await articles.evaluateAll((nodes) =>
      nodes.map((node) => ({
        article: node.getBoundingClientRect().width,
        column: node.parentElement!.getBoundingClientRect().width,
        left: node.getBoundingClientRect().left,
        right: node.getBoundingClientRect().right,
        columnRight: node.parentElement!.getBoundingClientRect().right,
      })),
    );
    const [user, agent] = widths;
    const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    console.log(JSON.stringify({ viewport: name, width, documentWidth, user, agent }));
    expect(Math.abs(agent!.article - agent!.column), 'Agent fills the message column').toBeLessThan(
      1,
    );
    expect(user!.article, 'User remains capped at 92% or less').toBeLessThanOrEqual(
      user!.column * 0.92 + 1,
    );
    expect(Math.abs(user!.right - user!.columnRight), 'User stays right aligned').toBeLessThan(1);
    expect(documentWidth, 'No document horizontal overflow').toBeLessThanOrEqual(width);
    for (const code of await articles.locator('pre').all()) {
      expect(await code.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
      await expect(code).toHaveCSS('overflow-x', 'auto');
    }
    await page.screenshot({
      path: `${output}/agentResponseWidth${name}.png`,
      animations: 'disabled',
    });
  }
  expect(errors, 'No browser or HTTP errors').toEqual([]);
} finally {
  await browser.close();
  await backend.close();
}
