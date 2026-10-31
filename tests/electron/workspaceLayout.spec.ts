import { test, expect, expectUnclipped, openConversation, sendPrompt } from './parityFixture.js';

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
  const details = page.getByRole('complementary', { name: 'Agent details', exact: true });
  const left = await sessions.boundingBox();
  const center = await chat.boundingBox();
  const right = await details.boundingBox();

  expect(left!.x + left!.width).toBeLessThanOrEqual(center!.x);
  expect(center!.x + center!.width).toBeLessThanOrEqual(right!.x);

  await expectUnclipped(page, '#composer-message');

  const draft = page.getByRole('textbox', { name: 'Message', exact: true });

  await draft.fill('Keep the draft');
  await page.getByRole('button', { name: 'Close agent details', exact: true }).click();

  await expect(details).toBeHidden();
  expect((await chat.boundingBox())!.width).toBeGreaterThan(center!.width);
  await expect(draft).toHaveValue('Keep the draft');

  await page.getByRole('button', { name: 'Agent details', exact: true }).click();

  await expect(details).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });

  await expect(sessions).toBeHidden();
  await expect(details).toBeHidden();

  await expectUnclipped(page, '#composer-message');
  await page.getByRole('button', { name: 'Agent details', exact: true }).click();

  const close = page.getByRole('button', { name: 'Close agent details', exact: true });

  await expect(close).toBeFocused();

  await page.keyboard.press('Shift+Tab');

  await expect(details.getByText('Instructions', { exact: true })).toBeFocused();

  await page.keyboard.press('Tab');

  await expect(close).toBeFocused();

  await page.keyboard.press('Escape');

  await expect(details).toBeHidden();
  await expect(page.getByRole('button', { name: 'Agent details', exact: true })).toBeFocused();
  await expect(draft).toHaveValue('Keep the draft');

  await page.getByRole('button', { name: 'Open menu', exact: true }).click();

  await expect(sessions).toBeVisible();
  await expect(page.getByRole('link', { name: 'Manage agents', exact: true })).toBeFocused();

  await page.keyboard.press('Shift+Tab');

  await expect(page.getByRole('link', { name: 'Project settings', exact: true })).toBeFocused();

  await page.keyboard.press('Escape');

  await expect(sessions).toBeHidden();
  await expect(page.getByRole('button', { name: 'Open menu', exact: true })).toBeFocused();
  await expect(draft).toHaveValue('Keep the draft');
});
