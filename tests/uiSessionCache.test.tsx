// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import type { SessionView, Snapshot } from '../src/ui/apiTypes.ts';
import { createSessionCacheWriter, readSessionCache } from '../src/ui/hooks/sessionCache.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { Conversation } from '../src/ui/screens/conversation.tsx';
import { sessionView, TestSocket } from './uiFixtures.ts';

vi.mock('../src/ui/hooks/sessionCache.ts', () => ({
  readSessionCache: vi.fn(),
  createSessionCacheWriter: vi.fn(),
}));

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

beforeEach(() => {
  TestSocket.instances = [];
  localStorage.clear();
  vi.stubGlobal('WebSocket', TestSocket);
  vi.mocked(readSessionCache).mockReset().mockResolvedValue(null);
  vi.mocked(createSessionCacheWriter)
    .mockReset()
    .mockImplementation(() => ({
      schedule: vi.fn(),
      flush: vi.fn(),
    }));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('cached history is display-only; a lower fresh sequence and subsequent live changes win', async () => {
  const pending = deferred<Snapshot>();
  const cached = sessionView({
    title: 'Old sequence 900',
    messages: [{ role: 'assistant', content: 'Old history' }],
  });
  vi.mocked(readSessionCache).mockResolvedValue(cached);
  const reads = vi.spyOn(api, 'snapshot').mockReturnValue(pending.promise);
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});

  expect(result.current.cachedView).toEqual(cached);
  expect(result.current.snapshot).toBeNull();
  const fresh: Snapshot = { sequence: 1, view: sessionView({ title: 'Fresh' }) };
  await act(async () => pending.resolve(fresh));

  expect(result.current.snapshot).toEqual(fresh);
  act(() =>
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 2,
      change: { fields: { title: 'Live' } },
    }),
  );
  expect(result.current.snapshot?.sequence).toBe(2);
  expect(result.current.snapshot?.view.title).toBe('Live');
  expect(result.current.snapshot?.view.messages).toEqual(fresh.view.messages);
  expect(reads).toHaveBeenCalledOnce();
});

test('a late cache result cannot override a fresh snapshot or leak across session IDs', async () => {
  const cache = deferred<SessionView | null>();
  vi.mocked(readSessionCache).mockReturnValueOnce(cache.promise).mockResolvedValue(null);
  vi.spyOn(api, 'snapshot').mockImplementation(async (id) => ({
    sequence: 1,
    view: sessionView({ title: id }),
  }));
  const { result, rerender } = renderHook(({ id }) => useSession(id), {
    initialProps: { id: 'chat' },
  });
  await act(async () => {});
  await act(async () => cache.resolve(sessionView({ title: 'Stale' })));

  expect(result.current.snapshot?.view.title).toBe('chat');
  rerender({ id: 'other' });
  await act(async () => {});
  expect(result.current.cachedView).toBeNull();
  expect(result.current.snapshot?.view.title).toBe('other');
});

test('an abandoned cache read cannot display the previous session history', async () => {
  const cache = deferred<SessionView | null>();
  vi.mocked(readSessionCache).mockReturnValueOnce(cache.promise).mockResolvedValue(null);
  vi.spyOn(api, 'snapshot').mockReturnValue(new Promise(() => {}));
  const { result, rerender } = renderHook(({ id }) => useSession(id), {
    initialProps: { id: 'chat' },
  });
  rerender({ id: 'other' });
  await act(async () => cache.resolve(sessionView({ title: 'Private old history' })));

  expect(result.current.cachedView).toBeNull();
  expect(result.current.snapshot).toBeNull();
});

test('a cache miss or handled storage failure does not block live state', async () => {
  vi.mocked(readSessionCache).mockResolvedValue(null);
  vi.spyOn(api, 'snapshot').mockResolvedValue({ sequence: 0, view: sessionView() });
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});

  expect(result.current.cachedView).toBeNull();
  expect(result.current.snapshot?.sequence).toBe(0);
  expect(result.current.error).toBe('');
});

test('schedules live views and flushes the writer on unmount', async () => {
  const writer = { schedule: vi.fn(), flush: vi.fn() };
  vi.mocked(createSessionCacheWriter).mockReturnValue(writer);
  const initial = sessionView();
  vi.spyOn(api, 'snapshot').mockResolvedValue({ sequence: 0, view: initial });
  const { result, unmount } = renderHook(() => useSession('chat'));
  await act(async () => {});

  expect(createSessionCacheWriter).toHaveBeenCalledExactlyOnceWith('chat');
  expect(writer.schedule).toHaveBeenCalledExactlyOnceWith(initial);
  act(() =>
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 1,
      change: { fields: { title: 'Latest' } },
    }),
  );
  expect(writer.schedule).toHaveBeenCalledTimes(2);
  expect(writer.schedule).toHaveBeenLastCalledWith(result.current.snapshot!.view);
  expect(writer.schedule.mock.lastCall?.[0].title).toBe('Latest');
  expect(writer.flush).not.toHaveBeenCalled();

  unmount();
  expect(writer.flush).toHaveBeenCalledOnce();
});

test('Conversation shows cached history without controls or dialogs, then enables fresh controls', async () => {
  const pending = deferred<Snapshot>();
  vi.mocked(readSessionCache).mockResolvedValue(
    sessionView({
      messages: [{ role: 'assistant', content: 'Cached reply' }],
      notices: [{ type: 'warning', message: 'Stale warning' }],
      dialog: { id: 'old', method: 'confirm', title: 'Stale confirmation' },
    }),
  );
  vi.spyOn(api, 'snapshot').mockReturnValue(pending.promise);
  const command = vi.spyOn(api, 'command').mockResolvedValue();
  const onMetadata = vi.fn();
  render(<Conversation id="chat" onMetadata={onMetadata} />);
  await screen.findByText('Cached reply');

  expect(
    screen.getByText('Showing cached messages. Checking for updates…').getAttribute('role'),
  ).toBe('status');
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('Stale warning')).toBeNull();
  expect(command).not.toHaveBeenCalled();
  expect(onMetadata).not.toHaveBeenCalled();

  await act(async () => pending.resolve({ sequence: 0, view: sessionView() }));
  expect(screen.queryByText('Cached reply')).toBeNull();
  expect(screen.queryByText('Showing cached messages. Checking for updates…')).toBeNull();
  const input = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'Fresh prompt' } });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(false);
});
