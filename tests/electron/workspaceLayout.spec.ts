import {
  test,
  expect,
  expectUnclipped,
  openConversation,
  sendPrompt,
  snapshot,
} from './parityFixture.ts';

test('long conversations cannot scroll the document past the workspace', async ({ desktop }) => {
  const { page } = desktop;

  await openConversation(page);
  await sendPrompt(page, 'A paragraph for the scrolling regression.\n\n'.repeat(60));
  await expect.poll(async () => (await snapshot(page)).view.status).toBe('settled');
  await expect(page.getByRole('button', { name: 'Copy message', exact: true })).toHaveCount(2);

  const transcript = page.getByRole('region', { name: 'Conversation transcript', exact: true });

  for (const viewport of [
    { width: 1280, height: 860 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await transcript.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect.poll(() => transcript.evaluate((node) => node.scrollTop)).toBe(0);
    await transcript.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect.poll(() => transcript.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);

    await transcript.hover();
    await page.mouse.wheel(0, 10000);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

    await expect
      .poll(() =>
        page.evaluate(() => ({
          height: document.documentElement.scrollHeight,
          viewport: window.innerHeight,
          scrollY: window.scrollY,
        })),
      )
      .toEqual({ height: viewport.height, viewport: viewport.height, scrollY: 0 });
    await expectUnclipped(page, '#composer-message');
  }
});

test('keeps the automation add button beside its title on desktop and mobile', async ({
  desktop,
}) => {
  const { page } = desktop;

  await openConversation(page);

  for (const viewport of [
    { width: 1280, height: 860 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);

    const details = page.getByRole('complementary', { name: 'Bot details', exact: true });

    if (viewport.width < 900) {
      await expect(details).toBeHidden();
      await page.getByRole('button', { name: 'Bot details and automations', exact: true }).click();
    }

    await expect(details).toBeVisible();

    const title = await details
      .getByRole('heading', { name: 'Automations', exact: true })
      .boundingBox();
    const add = await details
      .getByRole('button', { name: 'New automation', exact: true })
      .boundingBox();

    expect(add!.x).toBeGreaterThanOrEqual(title!.x + title!.width);
    expect(Math.abs(add!.y + add!.height / 2 - title!.y - title!.height / 2)).toBeLessThan(1);
    await expect(details.getByRole('region', { name: 'Token usage', exact: true })).toHaveCount(0);
  }
});

test('desktop places sessions, chat and details in order and keeps narrow drawers keyboard accessible', async ({
  desktop,
}) => {
  const { page } = desktop;

  await page.setViewportSize({ width: 1280, height: 860 });
  await openConversation(page);
  await sendPrompt(page, 'Check the desktop layout');

  await expect(
    page.getByText('Fixture reply: Check the desktop layout', { exact: true }),
  ).toBeVisible();

  const sessions = page.getByRole('complementary', { name: 'Sessions', exact: true });
  const chat = page.getByRole('main');
  const details = page.getByRole('complementary', { name: 'Bot details', exact: true });
  const left = await sessions.boundingBox();
  const center = await chat.boundingBox();
  const right = await details.boundingBox();

  expect(left!.x + left!.width).toBeLessThanOrEqual(center!.x);
  expect(center!.x + center!.width).toBeLessThanOrEqual(right!.x);

  const settings = await sessions
    .getByRole('link', { name: 'Settings', exact: true })
    .boundingBox();
  const machine = await sessions
    .getByRole('button', { name: 'Switch machine', exact: true })
    .boundingBox();

  expect(machine!.y).toBe(settings!.y);
  expect(machine!.x).toBeGreaterThanOrEqual(settings!.x + settings!.width);

  await expectUnclipped(page, '#composer-message');

  const draft = page.getByRole('textbox', { name: 'Message', exact: true });

  await draft.fill('Keep the draft');
  await page.getByRole('button', { name: 'Close bot details', exact: true }).click();

  await expect(details).toBeHidden();
  expect((await chat.boundingBox())!.width).toBeGreaterThan(center!.width);
  await expect(draft).toHaveValue('Keep the draft');

  await page.getByRole('button', { name: 'Bot details and automations', exact: true }).click();

  await expect(details).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });

  await expect(sessions).toBeHidden();
  await expect(details).toBeHidden();

  await expectUnclipped(page, '#composer-message');
  await page.getByRole('button', { name: 'Bot details and automations', exact: true }).click();

  const close = page.getByRole('button', { name: 'Close bot details', exact: true });

  await expect(close).toBeFocused();

  await page.keyboard.press('Shift+Tab');

  await expect(details.getByRole('button', { name: 'New automation', exact: true })).toBeFocused();

  await page.keyboard.press('Tab');

  await expect(close).toBeFocused();

  await page.keyboard.press('Escape');

  await expect(details).toBeHidden();
  await expect(
    page.getByRole('button', { name: 'Bot details and automations', exact: true }),
  ).toBeFocused();
  await expect(draft).toHaveValue('Keep the draft');

  await page.getByRole('button', { name: 'Open menu', exact: true }).click();

  await expect(sessions).toBeVisible();
  await expect(sessions.getByRole('button', { name: 'Add category', exact: true })).toBeFocused();

  await page.keyboard.press('Shift+Tab');

  await expect(sessions.getByRole('button', { name: 'Switch machine', exact: true })).toBeFocused();

  await page.keyboard.press('Escape');

  await expect(sessions).toBeHidden();
  await expect(page.getByRole('button', { name: 'Open menu', exact: true })).toBeFocused();
  await expect(draft).toHaveValue('Keep the draft');
});
