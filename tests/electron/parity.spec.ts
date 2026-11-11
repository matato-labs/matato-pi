import {
  test,
  expect,
  openConversation,
  sendPrompt,
  snapshot,
  savedTurns,
  retainedBot,
  seedArchivedBot,
  expectUnclipped,
  scrollGap,
  scrollFromBottom,
} from './parityFixture.ts';

test.skip(
  !process.env.MATATO_PI_ELECTRON_PATH,
  'Parity evidence requires MATATO_PI_ELECTRON_PATH, not a development shell',
);

test('packaged settings save survives restart and supplies new conversation defaults', async ({
  desktop,
}) => {
  const { page } = desktop;

  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption('test/fixture');
  await page.getByRole('combobox', { name: 'Thinking level', exact: true }).selectOption('high');

  await expect(page.getByRole('textbox', { name: 'Timezone', exact: true })).toHaveValue(
    'Europe/Berlin',
  );

  await page.getByRole('textbox', { name: 'Timezone', exact: true }).fill('America/New_York');
  await page.getByRole('button', { name: 'Save defaults', exact: true }).click();

  await expect(
    page.getByRole('status').filter({ hasText: 'Project defaults saved' }),
  ).toBeVisible();

  await desktop.restart();
  await desktop.page.getByRole('link', { name: 'Settings', exact: true }).click();

  await expect(desktop.page.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue(
    'test/fixture',
  );
  await expect(
    desktop.page.getByRole('combobox', { name: 'Thinking level', exact: true }),
  ).toHaveValue('high');
  await expect(desktop.page.getByRole('textbox', { name: 'Timezone', exact: true })).toHaveValue(
    'America/New_York',
  );

  await desktop.page.screenshot({ path: test.info().outputPath('settingsPersisted.png') });
  await desktop.page.goto(new URL('/', desktop.page.url()).href);
  await openConversation(desktop.page);
  await sendPrompt(desktop.page, 'Verify saved defaults');
  await expect(
    desktop.page.getByText('Fixture reply: Verify saved defaults', { exact: true }),
  ).toBeVisible();

  const { view } = await snapshot(desktop.page);

  expect(view.model).toMatchObject({ provider: 'test', id: 'fixture' });
  expect(view.thinking_level).toBe('high');
});

test('packaged archived agent keeps its canonical conversation accessible as read-only history', async ({
  desktop,
}) => {
  const { page } = desktop;

  await openConversation(page);
  await sendPrompt(page, 'Retained archived history');

  await expect(
    page.getByText('Fixture reply: Retained archived history', { exact: true }),
  ).toBeVisible();

  const sessionUrl = page.url();
  const { metadata } = await snapshot(page);

  expect(metadata?.agent_id).toBeTruthy();

  expect(
    (
      await page.request.post(
        new URL(`/api/ui${new URL(page.url()).pathname}/stop`, page.url()).href,
      )
    ).ok(),
  ).toBe(true);

  seedArchivedBot(desktop, metadata!.agent_id!);

  await page.goto(new URL('/', page.url()).href);

  await expect(page).toHaveURL(sessionUrl);
  await expect(
    page.getByText('This bot is archived. Conversation history is read-only.', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Fixture reply: Retained archived history', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Resume', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Rename conversation', exact: true })).toHaveCount(
    0,
  );
  expect(savedTurns(desktop)).toMatchObject([
    { message: 'Retained archived history', status: 'completed' },
  ]);

  await page.screenshot({ path: test.info().outputPath('archivedHistory.png') });
});

test('packaged archived bot can finish its admitted dialog but cannot start another message', async ({
  desktop,
}) => {
  const { page } = desktop;

  await openConversation(page);
  await sendPrompt(page, 'Request input parity fixture');

  await expect(
    page.getByRole('heading', { name: 'Fixture needs a decision', exact: true }),
  ).toBeVisible();

  const { metadata } = await snapshot(page);

  seedArchivedBot(desktop, metadata!.agent_id!);

  await page.reload();

  await expect(
    page.getByText('This bot is archived. Conversation history is read-only.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  await page
    .getByRole('textbox', { name: 'Your response', exact: true })
    .fill('Finish admitted work');
  await page.getByRole('button', { name: 'Submit', exact: true }).click();

  await expect(
    page.getByText('Fixture decision: Finish admitted work', { exact: true }),
  ).toBeVisible();
  expect(savedTurns(desktop)[0]?.status).toBe('completed');
});

test('packaged bot deletion requires confirmation and hides retained conversation data', async ({
  desktop,
}) => {
  const { page } = desktop;
  await openConversation(page);
  await sendPrompt(page, 'Delete this conversation');
  await expect(
    page.getByText('Fixture reply: Delete this conversation', { exact: true }),
  ).toBeVisible();
  const { metadata } = await snapshot(page);
  const sessionUrl = page.url();
  const automation = await page.request.post(new URL('/api/automations', page.url()).href, {
    data: {
      job_name: 'Retained deletion job',
      agent_id: metadata!.agent_id!,
      enabled: false,
      schedule: '0 9 * * *',
      user_prompt: 'Retain this automation',
      can_overlap: false,
    },
  });
  expect(automation.status()).toBe(201);
  const retained = retainedBot(desktop, metadata!.agent_id!);
  expect(retained.automations).toHaveLength(1);
  expect(retained.deleted_at).toBeNull();
  await page.getByRole('button', { name: 'Edit bot', exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(
    page.getByText(
      'Delete this bot? This stops its work and hides the bot, its conversations, and its automations. All records and files are retained.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeFocused();
  expect(
    (
      await page.request.get(
        new URL(`/api/ui${new URL(sessionUrl).pathname}/snapshot`, page.url()).href,
      )
    ).status(),
  ).toBe(200);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const deletion = page.waitForResponse(
    (response) =>
      response.request().method() === 'DELETE' &&
      new URL(response.url()).pathname === `/api/ui/agents/${metadata!.agent_id}`,
  );
  await page.getByRole('button', { name: 'Delete bot', exact: true }).click();
  expect((await deletion).status()).toBe(204);
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole('heading', { name: 'Create your first bot', exact: true }),
  ).toBeVisible();
  expect(
    (
      await page.request.get(
        new URL(`/api/ui${new URL(sessionUrl).pathname}/snapshot`, page.url()).href,
      )
    ).status(),
  ).toBe(404);
  const agents = await page.request.get(
    new URL('/api/ui/agents?include_archived=true', page.url()).href,
  );
  expect(agents.status()).toBe(200);
  expect((await agents.json()).agents).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ id: metadata!.agent_id })]),
  );
  expect(
    (
      await page.request.get(
        new URL(`/api/automations/${retained.automations[0]!.id}`, page.url()).href,
      )
    ).status(),
  ).toBe(404);
  const after = retainedBot(desktop, metadata!.agent_id!);
  expect(after.deleted_at).toEqual(expect.any(String));
  expect(after).toEqual({ ...retained, deleted_at: after.deleted_at });
  expect(savedTurns(desktop)).toMatchObject([
    { message: 'Delete this conversation', status: 'completed' },
  ]);
});

test('packaged transcript replaces latest thinking and working dots with the settled reply', async ({
  desktop,
}) => {
  const { page } = desktop;

  await openConversation(page);
  await sendPrompt(page, 'Stream parity fixture');
  const working = page.getByRole('status', { name: 'Bot is working' });
  const thinking = page.getByText('Checking the response before sending the final answer.', {
    exact: true,
  });

  await expect(working).toBeVisible();
  await expect(thinking).toBeVisible();
  await expect(page.locator('#messages details')).toHaveCount(0);
  await expect(page.locator('#messages')).not.toContainText('Fixture stream: first chunk');
  expect((await snapshot(page)).view.status).toBe('working');
  expect(savedTurns(desktop)[0]?.status).toBe('running');
  await expect(page.locator('#messages')).not.toContainText('+ complete');

  await page.screenshot({ path: test.info().outputPath('streamingPartial.png') });

  await expect(working).toBeVisible();
  // The fixture uses two 2.5-second timers; allow for slower CI scheduling.
  await expect(
    page.getByText('Fixture stream: first chunk + second chunk + complete', { exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await snapshot(page)).view.status).toBe('settled');
  await expect(working).toHaveCount(0);
  await expect(thinking).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('finalAnswer.png') });
  expect(savedTurns(desktop)).toMatchObject([
    { message: 'Stream parity fixture', status: 'completed' },
  ]);
});

test('packaged inline extension input reaches Pi and completes the waiting turn', async ({
  desktop,
}) => {
  const { page } = desktop;

  await openConversation(page);
  await sendPrompt(page, 'Request input parity fixture');

  const dialog = page.locator('#agent-dialog');

  await expect(
    dialog.getByRole('heading', { name: 'Fixture needs a decision', exact: true }),
  ).toBeVisible();
  expect((await snapshot(page)).view.status).toBe('waiting_for_input');
  expect(savedTurns(desktop)[0]?.status).toBe('waiting');

  await dialog
    .getByRole('textbox', { name: 'Your response', exact: true })
    .fill('Use the local fixture');
  await page.screenshot({ path: test.info().outputPath('inlineDialog.png') });
  await dialog.getByRole('button', { name: 'Submit', exact: true }).click();

  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByText('Fixture decision: Use the local fixture', { exact: true }),
  ).toBeVisible();
  await expect.poll(async () => (await snapshot(page)).view.status).toBe('settled');
  expect(savedTurns(desktop)[0]?.status).toBe('completed');
});

test('packaged durable follow-up survives reload and abort restores it without dispatching', async ({
  desktop,
}) => {
  const { page } = desktop;

  await openConversation(page);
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
  await input.press('Escape');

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

  await expect(
    page.getByText('Fixture reply: A fresh turn after abort', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('#messages')).not.toContainText(followUp);
  expect(savedTurns(desktop)[1]?.status).toBe('cancelled');

  const sessionPath = new URL(page.url()).pathname;

  await desktop.restart();
  await desktop.page.goto(new URL(sessionPath, desktop.page.url()).href);

  await expect(
    desktop.page.getByText('Fixture reply: A fresh turn after abort', { exact: true }),
  ).toBeVisible();
  await expect(desktop.page.locator('#messages')).not.toContainText(followUp);
  expect(savedTurns(desktop)[1]?.status).toBe('cancelled');
});

test('packaged narrow CSS viewport keeps core controls reachable and keyboard focus visible', async ({
  desktop,
}) => {
  const { page } = desktop;

  await openConversation(page);
  await page.setViewportSize({ width: 390, height: 844 });

  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(390);
  await expect(page.locator('#session-sidebar')).toBeHidden();

  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Narrow desktop fixture');

  for (const selector of [
    '#composer-message',
    '#composer-action',
    '#mobile-menu-button',
    '#details-button',
  ]) {
    await expectUnclipped(page, selector);
  }

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  await page.getByRole('textbox', { name: 'Message', exact: true }).press('Tab');

  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeFocused();

  const focus = await page.locator('#composer-action').evaluate((node) => ({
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

  await expectUnclipped(page, '#create-agent-link');
  await expectUnclipped(page, '#project-settings-link');
  await page.keyboard.press('Escape');

  await expect(page.getByRole('button', { name: 'Open menu', exact: true })).toBeFocused();

  await page.getByRole('button', { name: 'Send', exact: true }).click();

  await expect(
    page.getByText('Fixture reply: Narrow desktop fixture', { exact: true }),
  ).toBeVisible();
});

test('packaged transcript follows at 95px but preserves reading position at the 96px boundary', async ({
  desktop,
}) => {
  const { page } = desktop;

  await openConversation(page);

  const longPrompt = Array.from(
    { length: 45 },
    (_, index) => `Paragraph ${index + 1}: local transcript scrolling fixture.`,
  ).join('\n\n');

  await sendPrompt(page, longPrompt);

  await expect.poll(async () => (await snapshot(page)).view.status).toBe('settled');
  await expect(
    page
      .getByRole('log')
      .getByText('Fixture reply: Paragraph 1: local transcript scrolling fixture.', {
        exact: true,
      }),
  ).toBeVisible();
  await expect.poll(() => scrollGap(page)).toBeLessThan(1);

  await scrollFromBottom(page, 95);

  expect(await scrollGap(page)).toBe(95);

  await sendPrompt(page, 'Inside follow boundary');

  await expect(
    page.getByText('Fixture reply: Inside follow boundary', { exact: true }),
  ).toBeVisible();
  await expect.poll(() => scrollGap(page)).toBeLessThan(1);

  const readingPosition = await scrollFromBottom(page, 96);

  expect(await scrollGap(page)).toBe(96);

  await sendPrompt(page, 'Outside follow boundary');

  await expect(
    page.getByText('Fixture reply: Outside follow boundary', { exact: true }),
  ).toHaveCount(1);
  await expect.poll(async () => (await snapshot(page)).view.status).toBe('settled');
  expect(await page.locator('#transcript').evaluate((node) => node.scrollTop)).toBe(
    readingPosition,
  );
  expect(await scrollGap(page)).toBeGreaterThan(96);

  await page.screenshot({ path: test.info().outputPath('followBoundary.png') });
});
