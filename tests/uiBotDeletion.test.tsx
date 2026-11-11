// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
import { agent, mockWorkspace, TestSocket } from './uiFixtures.ts';

beforeEach(() => {
  localStorage.clear();
  mockWorkspace();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function CurrentPath() {
  return <output aria-label="Current path">{useLocation().pathname}</output>;
}

function mount(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <CurrentPath />
    </MemoryRouter>,
  );
}

it.each([false, true])(
  'shows retention warning and hides an archived=%s bot only after explicit confirmation',
  async (archived) => {
    vi.mocked(api.agents).mockResolvedValue({
      agents: [
        { ...agent, archived_at: archived ? '2026-06-16' : null },
        { ...agent, id: 2, name: 'Other Agent' },
      ],
    });
    let complete!: () => void;
    const remove = vi.spyOn(api, 'deleteAgent').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    mount('/agents/1/edit');
    const name = await screen.findByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Discard deleted bot draft' } });
    localStorage.setItem('unrelated-draft', 'Keep other bot input');
    const trigger = screen.getByRole('button', { name: 'Delete' });
    expect(trigger.getAttribute('type')).toBe('button');
    fireEvent.click(trigger);
    expect(remove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    const confirm = screen.getByRole('button', { name: 'Delete bot' });
    const warning = document.getElementById(confirm.getAttribute('aria-describedby')!);
    expect(warning?.textContent).toMatch(
      /stops its work and hides the bot, its conversations, and its automations.*All records and files are retained/s,
    );
    expect(warning?.textContent).not.toMatch(/permanent|cannot be undone|irreversible|restore/i);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete bot' }));
    expect(name.matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel' }).matches(':disabled')).toBe(true);
    expect(remove).toHaveBeenCalledExactlyOnceWith(1);
    vi.mocked(api.agents).mockResolvedValue({ agents: [{ ...agent, id: 2, name: 'Other Agent' }] });
    await act(async () => complete());
    await waitFor(() =>
      expect(screen.getByLabelText('Current path').textContent).toBe('/sessions/other'),
    );
    expect(screen.queryByRole('heading', { name: 'Create a bot' })).toBeNull();
    expect(Object.values(localStorage).join('')).not.toContain('Discard deleted bot draft');
    expect(localStorage.getItem('unrelated-draft')).toBe('Keep other bot input');
    await screen.findByRole('link', { name: 'Other Agent' });
    expect(screen.queryByRole('link', { name: 'Support Agent' })).toBeNull();
    await waitFor(() => expect(api.createSession).toHaveBeenLastCalledWith(2));
  },
);

it.each(['/agents/1/edit', '/sessions/chat'])(
  'returns home to the first-bot empty state after deleting the last bot from %s',
  async (path) => {
    vi.mocked(api.agents).mockResolvedValue({ agents: [agent] });
    let complete!: () => void;
    vi.spyOn(api, 'deleteAgent').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    mount(path);
    if (path.startsWith('/sessions/'))
      fireEvent.click(await screen.findByRole('button', { name: 'Edit bot' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete bot' }));
    vi.mocked(api.agents).mockResolvedValue({ agents: [] });
    await act(async () => complete());
    await screen.findByRole('heading', { name: 'Create your first bot' });
    expect(screen.getByLabelText('Current path').textContent).toBe('/');
    expect(screen.queryByRole('heading', { name: 'Create a bot' })).toBeNull();
    expect(api.deleteAgent).toHaveBeenCalledExactlyOnceWith(1);
    expect(api.createSession).not.toHaveBeenCalled();
  },
);

it('leaves the profile and draft available after a deletion failure without retrying', async () => {
  const remove = vi.spyOn(api, 'deleteAgent').mockRejectedValue(new Error('Deletion unavailable'));
  mount('/agents/1/edit');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Keep this draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete bot' }));
  await screen.findByText('Deletion unavailable');
  expect(remove).toHaveBeenCalledExactlyOnceWith(1);
  expect(screen.getByLabelText('Current path').textContent).toBe('/agents/1/edit');
  await waitFor(() => expect(Object.values(localStorage).join('')).toContain('Keep this draft'));
  expect(screen.getByRole('button', { name: 'Cancel' }).matches(':disabled')).toBe(false);
});

it('preserves pending conversation edits while deletion is pending and after it fails', async () => {
  let reject!: (error: Error) => void;
  const remove = vi.spyOn(api, 'deleteAgent').mockImplementation(
    () =>
      new Promise<void>((_resolve, fail) => {
        reject = fail;
      }),
  );
  mount('/sessions/chat');
  const message = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  vi.useFakeTimers();
  fireEvent.change(message, { target: { value: 'Original draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Edit bot' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete bot' }));
  fireEvent.change(message, { target: { value: 'Newer draft during deletion\n日本語 🧪' } });
  expect(message.value).toBe('Newer draft during deletion\n日本語 🧪');
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  await act(async () => reject(new Error('Deletion unavailable')));
  expect(screen.getByText('Deletion unavailable')).toBeTruthy();
  expect(remove).toHaveBeenCalledExactlyOnceWith(1);
  expect(screen.getByLabelText('Current path').textContent).toBe('/sessions/chat');
  expect(message.value).toBe('Newer draft during deletion\n日本語 🧪');
  expect(TestSocket.instances.some((socket) => !socket.closed)).toBe(true);
  act(() => window.dispatchEvent(new Event('pagehide')));
  act(() => vi.advanceTimersByTime(1000));
  expect(localStorage.getItem('pi-draft:chat')).toBe('Newer draft during deletion\n日本語 🧪');
  cleanup();
  vi.useRealTimers();
  mount('/sessions/chat');
  expect((await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })).value).toBe(
    'Newer draft during deletion\n日本語 🧪',
  );
});

it('leaves a deleted selected conversation, closes its socket, and clears only its current draft', async () => {
  vi.spyOn(api, 'deleteAgent').mockImplementation(async () => {
    vi.mocked(api.agents).mockResolvedValue({ agents: [{ ...agent, id: 2, name: 'Other Agent' }] });
  });
  mount('/sessions/chat');
  const message = await screen.findByRole('textbox', { name: 'Message' });
  const deletedSocket = TestSocket.instances.find(
    (socket) => new URL(socket.url).searchParams.get('session_id') === 'chat',
  );
  expect(deletedSocket).toBeDefined();
  expect(deletedSocket?.closed).toBe(false);
  vi.useFakeTimers();
  fireEvent.change(message, { target: { value: 'Deleted conversation draft' } });
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  localStorage.setItem('pi-draft:other', 'Other conversation draft');
  fireEvent.click(screen.getByRole('button', { name: 'Edit bot' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete bot' }));
  await act(async () => {});
  vi.useRealTimers();
  await waitFor(() =>
    expect(screen.getByLabelText('Current path').textContent).toBe('/sessions/other'),
  );
  expect(screen.queryByRole('heading', { name: 'Create a bot' })).toBeNull();
  expect(api.deleteAgent).toHaveBeenCalledExactlyOnceWith(1);
  expect(deletedSocket?.closed).toBe(true);
  expect(
    TestSocket.instances.some(
      (socket) => new URL(socket.url).searchParams.get('session_id') === 'other' && !socket.closed,
    ),
  ).toBe(true);
  expect(api.createSession).toHaveBeenCalledExactlyOnceWith(2);
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  vi.useFakeTimers();
  act(() => window.dispatchEvent(new Event('pagehide')));
  act(() => vi.advanceTimersByTime(1000));
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  expect(localStorage.getItem('pi-draft:other')).toBe('Other conversation draft');
});
