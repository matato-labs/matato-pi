// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
import { useReadAnswers } from '../src/ui/hooks/useReadAnswers.ts';
import { socketReads, agent, mockWorkspace, session } from './uiFixtures.ts';

beforeEach(() => {
  mockWorkspace();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.spyOn(api, 'readAnswers').mockResolvedValue({ session });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('shows an accessible new-answer label on the agent card and clears it after opening', async () => {
  vi.mocked(api.agents).mockResolvedValue({ agents: [{ ...agent, has_unread: true }] });
  vi.mocked(socketReads.snapshot).mockResolvedValue({
    sequence: 1,
    metadata: { ...session, unread_turn_ids: ['answer'] },
    view: { status: 'settled', messages: [{ role: 'assistant', content: 'Ready for review' }] },
  });
  vi.mocked(api.readAnswers).mockImplementation(async () => {
    vi.mocked(api.agents).mockResolvedValue({ agents: [{ ...agent, has_unread: false }] });

    return { session };
  });
  vi.mocked(document.hasFocus).mockReturnValue(false);
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
    </MemoryRouter>,
  );
  const unread = await screen.findByRole('link', { name: 'Support Agent — New answer' });
  await screen.findByText('Ready for review');

  expect(unread.getAttribute('aria-label')).toBe('Support Agent — New answer');
  expect(unread.querySelector('.bg-success')).not.toBeNull();
  expect(unread.textContent).toBe('SASupport Agent');
  expect(api.readAnswers).not.toHaveBeenCalled();

  vi.mocked(document.hasFocus).mockReturnValue(true);
  fireEvent.focus(window);
  const read = await screen.findByRole('link', { name: 'Support Agent' });

  expect(read.getAttribute('aria-label')).toBe('Support Agent');
  expect(read.querySelector('[aria-hidden="true"]:empty')).toBeNull();
  expect(screen.queryByText('New answer')).toBeNull();
  expect(api.readAnswers).toHaveBeenCalledExactlyOnceWith('chat', ['answer']);
});

it('prioritizes the orange working dot over a green unread answer', async () => {
  vi.mocked(api.agents).mockResolvedValue({
    agents: [{ ...agent, is_working: true, has_unread: true }],
  });
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
    </MemoryRouter>,
  );
  const working = await screen.findByRole('link', { name: 'Support Agent — Working' });

  expect(working.querySelector('.bg-orange-500')).not.toBeNull();
  expect(working.querySelector('.bg-success')).toBeNull();
  expect(working.title).toBe('Support Agent — Working');
});

it('acknowledges only displayed IDs, including a later answer received while focused', async () => {
  const onRead = vi.fn();
  const { rerender } = renderHook(({ ids }) => useReadAnswers('chat', ids, true, onRead), {
    initialProps: { ids: ['first'] },
  });
  await waitFor(() => expect(onRead).toHaveBeenCalledTimes(1));
  rerender({ ids: ['first'] });
  fireEvent.focus(window);

  expect(api.readAnswers).toHaveBeenCalledTimes(1);

  rerender({ ids: ['second'] });
  await waitFor(() => expect(onRead).toHaveBeenCalledTimes(2));

  expect(vi.mocked(api.readAnswers).mock.calls).toEqual([
    ['chat', ['first']],
    ['chat', ['second']],
  ]);
});

it('does not acknowledge hidden tabs, covered conversations, or unloaded answers', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const { rerender } = renderHook(({ ids, enabled }) => useReadAnswers('chat', ids, enabled), {
    initialProps: { ids: ['answer'], enabled: true },
  });
  fireEvent.focus(window);

  expect(api.readAnswers).not.toHaveBeenCalled();

  hidden.mockReturnValue(false);
  rerender({ ids: ['answer'], enabled: false });
  fireEvent(document, new Event('visibilitychange'));

  expect(api.readAnswers).not.toHaveBeenCalled();

  rerender({ ids: [], enabled: true });

  expect(api.readAnswers).not.toHaveBeenCalled();

  rerender({ ids: ['answer'], enabled: true });
  await waitFor(() => expect(api.readAnswers).toHaveBeenCalledExactlyOnceWith('chat', ['answer']));
});

it('preserves unread state on failure, shows feedback, and retries on focus', async () => {
  vi.mocked(api.readAnswers).mockRejectedValueOnce(new Error('Offline'));
  const onRead = vi.fn();
  const { result } = renderHook(() => useReadAnswers('chat', ['answer'], true, onRead));
  await waitFor(() => expect(result.current).toContain('Could not mark answers as read'));

  expect(onRead).not.toHaveBeenCalled();

  fireEvent.focus(window);
  await waitFor(() => expect(result.current).toBe(''));

  expect(onRead).toHaveBeenCalledTimes(1);
});

it('does not refresh an unmounted conversation when its acknowledgement finishes', async () => {
  let finish: (() => void) | undefined;
  vi.mocked(api.readAnswers).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ session });
      }),
  );
  const onRead = vi.fn();
  const { unmount } = renderHook(() => useReadAnswers('chat', ['answer'], true, onRead));
  unmount();
  await act(async () => finish?.());

  expect(onRead).not.toHaveBeenCalled();
});
