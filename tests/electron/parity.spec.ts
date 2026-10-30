import {
  test,
  expect,
  newConversation,
  sendPrompt,
  snapshot,
  savedTurns,
  expectUnclipped,
  scrollGap,
  scrollFromBottom,
} from './parityFixture.js';

test.skip(!process.env.PI_BOT_ELECTRON_PATH, 'Parity evidence requires PI_BOT_ELECTRON_PATH, not a development shell');

test('packaged settings save survives restart and supplies new conversation defaults', async ({ desktop }) => {
  const { page } = desktop;
  await page.getByRole('link', { name: 'Project settings', exact: true }).click();
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption('test/fixture');
  await page.getByRole('combobox', { name: 'Thinking level', exact: true }).selectOption('high');
  await page.getByRole('button', { name: 'Save defaults', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Project defaults saved' })).toBeVisible();
  await desktop.restart();
  await desktop.page.getByRole('link', { name: 'Project settings', exact: true }).click();
  await expect(desktop.page.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('test/fixture');
  await expect(desktop.page.getByRole('combobox', { name: 'Thinking level', exact: true })).toHaveValue('high');
  await desktop.page.screenshot({ path: test.info().outputPath('settingsPersisted.png') });
  await desktop.page.goto(new URL('/', desktop.page.url()).href);
  await newConversation(desktop.page);
  await expect(desktop.page.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('test/fixture');
  await expect(desktop.page.getByRole('combobox', { name: 'Thinking level', exact: true })).toHaveValue('high');
});

test('packaged cold-start rejection keeps the unsent draft and does not admit a turn', async ({ desktop }) => {
  const { page } = desktop;
  await page.getByRole('link', { name: 'Create agent', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Temporary rejection fixture');
  await page.getByRole('button', { name: 'Save agent', exact: true }).click();
  await newConversation(page);
  const { metadata } = await snapshot(page);
  expect(metadata?.agent_id).toBeTruthy();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
  const archived = await page.request.post(new URL(`/api/ui/agents/${metadata!.agent_id}/archive`, page.url()).href);
  expect(archived.status()).toBe(204);
  const draft = 'Keep this draft when the archived agent cannot cold-start.';
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(draft);
  const rejected = page.waitForResponse(
    (response) => response.url().endsWith('/command') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  expect((await rejected).ok()).toBe(false);
  await expect(page.locator('#session-error').getByRole('alert')).toContainText('Agent is archived or missing');
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(draft);
  expect(savedTurns(desktop)).toEqual([]);
  expect((await snapshot(page)).view.messages).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('coldStartDraft.png') });
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(draft);
  await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
});

test('packaged transcript renders intermediate RPC chunks before the settled reply', async ({ desktop }) => {
  const { page } = desktop;
  await newConversation(page);
  await sendPrompt(page, 'Stream parity fixture');
  await page.locator('#messages details.work > summary').click();
  const partial = page.locator('#partial-0');
  await expect(partial).toBeVisible();
  await expect(partial).toContainText('Fixture stream: first chunk');
  expect((await snapshot(page)).view.status).toBe('working');
  expect(savedTurns(desktop)[0]?.status).toBe('running');
  await expect(page.locator('#messages')).not.toContainText('+ complete');
  await page.screenshot({ path: test.info().outputPath('streamingPartial.png') });
  await expect(partial).toContainText('Fixture stream: first chunk + second chunk');
  await expect(page.getByText('Fixture stream: first chunk + second chunk + complete', { exact: true })).toBeVisible();
  await expect.poll(async () => (await snapshot(page)).view.status).toBe('settled');
  await expect(partial).toHaveCount(0);
  expect(savedTurns(desktop)).toMatchObject([{ message: 'Stream parity fixture', status: 'completed' }]);
});

test('packaged inline extension input reaches Pi and completes the waiting turn', async ({ desktop }) => {
  const { page } = desktop;
  await newConversation(page);
  await sendPrompt(page, 'Request input parity fixture');
  const dialog = page.locator('#agent-dialog');
  await expect(dialog.getByRole('heading', { name: 'Fixture needs a decision', exact: true })).toBeVisible();
  expect((await snapshot(page)).view.status).toBe('waiting_for_input');
  expect(savedTurns(desktop)[0]?.status).toBe('waiting');
  await dialog.getByRole('textbox', { name: 'Your response', exact: true }).fill('Use the local fixture');
  await page.screenshot({ path: test.info().outputPath('inlineDialog.png') });
  await dialog.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Fixture decision: Use the local fixture', { exact: true })).toBeVisible();
  await expect.poll(async () => (await snapshot(page)).view.status).toBe('settled');
  expect(savedTurns(desktop)[0]?.status).toBe('completed');
});

test('packaged durable follow-up survives reload and abort restores it without dispatching', async ({ desktop }) => {
  const { page } = desktop;
  await newConversation(page);
  await sendPrompt(page, 'Hold for peer fixture');
  await expect.poll(async () => (await snapshot(page)).view.status).toBe('working');
  const followUp = 'This follow-up must stay queued until explicitly sent';
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  await input.fill(followUp);
  await input.press('Alt+Enter');
  await expect(input).toHaveValue('');
  await expect(page.locator('#queued-follow-up')).toContainText(followUp);
  expect(savedTurns(desktop)).toMatchObject([
    { message: 'Hold for peer fixture', status: 'running' },
    { message: followUp, status: 'queued' },
  ]);
  await page.reload();
  await expect(page.locator('#queued-follow-up')).toContainText(followUp);
  await input.fill('Still editing');
  await page.screenshot({ path: test.info().outputPath('durableQueue.png') });
  await page.getByRole('button', { name: 'Abort and restore queue', exact: true }).click();
  await expect(input).toHaveValue(`${followUp}\n\nStill editing`);
  await expect(page.locator('#queued-follow-up')).toHaveCount(0);
  await expect.poll(async () => (await snapshot(page)).view.status).toBe('settled');
  expect(savedTurns(desktop)[1]).toEqual({
    message: followUp,
    status: 'cancelled',
    error: 'Aborted and restored to editor',
  });
  await page.screenshot({ path: test.info().outputPath('restoredQueue.png') });
  await page.reload();
  await expect(input).toHaveValue(`${followUp}\n\nStill editing`);
  await sendPrompt(page, 'A fresh turn after abort');
  await expect(page.getByText('Fixture reply: A fresh turn after abort', { exact: true })).toBeVisible();
  await expect(page.locator('#messages')).not.toContainText(followUp);
  expect(savedTurns(desktop)[1]?.status).toBe('cancelled');
  const sessionPath = new URL(page.url()).pathname;
  await desktop.restart();
  await desktop.page.goto(new URL(sessionPath, desktop.page.url()).href);
  await expect(desktop.page.getByText('Fixture reply: A fresh turn after abort', { exact: true })).toBeVisible();
  await expect(desktop.page.locator('#messages')).not.toContainText(followUp);
  expect(savedTurns(desktop)[1]?.status).toBe('cancelled');
});

test('packaged narrow CSS viewport keeps core controls reachable and keyboard focus visible', async ({ desktop }) => {
  const { page } = desktop;
  await newConversation(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(390);
  await expect(page.locator('#session-sidebar')).toBeHidden();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Narrow desktop fixture');
  for (const selector of [
    '#composer-message',
    '#model-select',
    '#thinking-level-select',
    '#composer-send',
    '#stop-button',
    '#mobile-menu-button',
    '#details-button',
  ]) {
    await expectUnclipped(page, selector);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('textbox', { name: 'Message', exact: true }).press('Tab');
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeFocused();
  const focus = await page.locator('#model-select').evaluate((node) => ({
    visible: node.matches(':focus-visible'),
    width: getComputedStyle(node).outlineWidth,
    style: getComputedStyle(node).outlineStyle,
  }));
  expect(focus).toMatchObject({ visible: true });
  expect(focus.width).not.toBe('0px');
  expect(focus.style).not.toBe('none');
  await page.screenshot({ path: test.info().outputPath('narrowFocus.png') });
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Sessions', exact: true })).toBeVisible();
  await expectUnclipped(page, '#conversation-search');
  await expectUnclipped(page, '#project-settings-link');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Open menu', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Fixture reply: Narrow desktop fixture', { exact: true })).toBeVisible();
});

test('packaged transcript follows at 95px but preserves reading position at the 96px boundary', async ({ desktop }) => {
  const { page } = desktop;
  await newConversation(page);
  const longPrompt = Array.from(
    { length: 45 },
    (_, index) => `Paragraph ${index + 1}: local transcript scrolling fixture.`,
  ).join('\n\n');
  await sendPrompt(page, longPrompt);
  await expect.poll(async () => (await snapshot(page)).view.status).toBe('settled');
  await expect(page.locator('#messages .message.agent')).toBeVisible();
  await expect.poll(() => scrollGap(page)).toBeLessThan(1);
  await scrollFromBottom(page, 95);
  expect(await scrollGap(page)).toBe(95);
  await sendPrompt(page, 'Inside follow boundary');
  await expect(page.getByText('Fixture reply: Inside follow boundary', { exact: true })).toBeVisible();
  await expect.poll(() => scrollGap(page)).toBeLessThan(1);
  const readingPosition = await scrollFromBottom(page, 96);
  expect(await scrollGap(page)).toBe(96);
  await sendPrompt(page, 'Outside follow boundary');
  await expect(page.getByText('Fixture reply: Outside follow boundary', { exact: true })).toHaveCount(1);
  await expect.poll(async () => (await snapshot(page)).view.status).toBe('settled');
  expect(await page.locator('#transcript').evaluate((node) => node.scrollTop)).toBe(readingPosition);
  expect(await scrollGap(page)).toBeGreaterThan(96);
  await page.screenshot({ path: test.info().outputPath('followBoundary.png') });
});
