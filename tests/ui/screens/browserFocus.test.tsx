// @vitest-environment jsdom
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import type { BrowserState } from '../../../src/shared/browser.ts';
import { browserApi } from '../../../src/ui/browserApi.ts';
import { Workspace } from '../../../src/ui/screens/workspace.tsx';
import { renderUi } from '../../support/ui/render.tsx';
import { seedSession } from '../../support/ui/socket.ts';
import { browserState, controlBrowser } from '../browserFixture.ts';

function mountDiscovery() {
  let resolve!: (state: BrowserState) => void;
  const metadata = new Promise<BrowserState>((done) => {
    resolve = done;
  });
  vi.spyOn(browserApi, 'state').mockReturnValue(metadata);
  vi.spyOn(browserApi, 'admission').mockResolvedValue({
    token: 'fixture',
    expiresAt: Date.now() + 30000,
  });
  seedSession();
  controlBrowser();
  const result = renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  return { ...result, resolve };
}

it.each([899, 900])(
  'moves focus out of the hidden composer when discovery opens fullscreen at %s px',
  async (width) => {
    vi.stubGlobal('innerWidth', width);
    const { container, resolve } = mountDiscovery();
    const user = userEvent.setup();
    const draft = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    await user.type(draft, 'Keep this draft');
    await act(async () => {
      resolve(browserState());
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Browser' })),
    );
    expect(container.querySelector('main')?.getAttribute('aria-hidden')).toBe('true');
    await user.keyboard('x');
    expect(draft.value).toBe('Keep this draft');
  },
);

it('ignores discovery received while hidden and permits discovery again in the foreground', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const { resolve } = mountDiscovery();
  await screen.findByRole('textbox', { name: 'Message' });
  hidden.mockReturnValue(true);
  await act(async () => {
    resolve(browserState());
  });
  expect(screen.getByRole('button', { name: 'Open browser' }).getAttribute('aria-expanded')).toBe(
    'false',
  );
  hidden.mockReturnValue(false);
  await act(async () => {
    vi.advanceTimersByTime(2000);
  });
  expect(screen.getByRole('tab', { name: 'Browser' }).getAttribute('aria-selected')).toBe('true');
});
