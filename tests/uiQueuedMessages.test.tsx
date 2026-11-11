// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
import { socketReads, mockWorkspace, session, sessionView } from './uiFixtures.ts';

const queued = { id: 'queued-turn', message: 'Check all repositories' };

beforeEach(() => {
  localStorage.clear();
  mockWorkspace();
  vi.mocked(socketReads.snapshot).mockResolvedValue({
    sequence: 1,
    metadata: session,
    view: sessionView({
      status: 'working',
      queue: { steering: [], followUp: [queued.message] },
      queued_turns: [queued],
    }),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount() {
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
    </MemoryRouter>,
  );
  return (await screen.findByRole('textbox', { name: 'Message' })) as HTMLTextAreaElement;
}

function nextSnapshot() {
  vi.mocked(socketReads.snapshot).mockResolvedValue({
    sequence: 2,
    metadata: session,
    view: sessionView({ status: 'working', queued_turns: [] }),
  });
}

it('moves the queued message before the existing draft, focuses the editor and requeues edits', async () => {
  const input = await mount();
  fireEvent.change(input, { target: { value: 'Keep my draft' } });
  nextSnapshot();
  fireEvent.click(screen.getByRole('button', { name: 'Edit queued message' }));
  await waitFor(() => expect(input.value).toBe(`${queued.message}\n\nKeep my draft`));
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(api.cancelQueued).toHaveBeenCalledExactlyOnceWith('chat', queued.id);
  expect(screen.queryByText('Up next')).toBeNull();
  expect(api.stopSession).not.toHaveBeenCalled();
  expect(api.command).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: 'Check only active repositories' } });
  fireEvent.click(screen.getByRole('button', { name: 'Queue follow-up' }));
  await waitFor(() =>
    expect(api.command).toHaveBeenCalledWith('chat', {
      type: 'follow_up',
      message: 'Check only active repositories',
    }),
  );
});

it('cancels a queued message without changing the draft or stopping the run', async () => {
  const input = await mount();
  fireEvent.change(input, { target: { value: 'Keep my draft' } });
  nextSnapshot();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel queued message' }));
  await waitFor(() => expect(screen.queryByText('Up next')).toBeNull());
  expect(input.value).toBe('Keep my draft');
  expect(api.cancelQueued).toHaveBeenCalledExactlyOnceWith('chat', queued.id);
  expect(api.stopSession).not.toHaveBeenCalled();
  expect(api.command).not.toHaveBeenCalled();
});

it.each(['Edit', 'Cancel'])('keeps the queued message and draft when %s fails', async (action) => {
  const input = await mount();
  vi.mocked(api.cancelQueued).mockRejectedValueOnce(new Error('Message already started'));
  fireEvent.change(input, { target: { value: 'Keep my draft' } });
  fireEvent.click(screen.getByRole('button', { name: `${action} queued message` }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Message already started');
  expect(input.value).toBe('Keep my draft');
  expect(screen.getByText(queued.message)).toBeTruthy();
});

it('disables queue controls while pending and preserves draft changes made during the request', async () => {
  const input = await mount();
  let finish = () => {};
  vi.mocked(api.cancelQueued).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Edit queued message' }));
  for (const name of ['Edit queued message', 'Cancel queued message']) {
    expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
  }
  fireEvent.change(input, { target: { value: 'Newer draft' } });
  nextSnapshot();
  finish();
  await waitFor(() => expect(input.value).toBe(`${queued.message}\n\nNewer draft`));
});
