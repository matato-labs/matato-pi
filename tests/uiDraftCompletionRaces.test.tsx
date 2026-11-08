// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import { clearConversationDraft } from '../src/ui/hooks/useConversation.ts';
import { Conversation } from '../src/ui/screens/conversation.tsx';
import { mockWorkspace, session, sessionView } from './uiFixtures.ts';

const exactDraft = '  日本語 🧑🏽‍💻 e\u0301 العربية\n\nsecond\tline\n尾\n  ';
const onMetadata = () => {};
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
const edit = (value: string) => fireEvent.change(input(), { target: { value } });
const tree = (id: string) => <Conversation key={id} id={id} onMetadata={onMetadata} />;

function pendingCommand() {
  let complete!: () => void;
  vi.mocked(api.command).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      complete = resolve;
    }),
  );
  return () => act(async () => complete());
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  mockWorkspace();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('restores aborted queued text to its original draft when abort completes after switching chats', async () => {
  vi.mocked(api.snapshot).mockResolvedValue({
    sequence: 1,
    metadata: session,
    view: sessionView({ status: 'working', queue: { steering: ['Steer'], followUp: ['Next'] } }),
  });
  const finish = pendingCommand();
  const chat = render(tree('chat'));
  await act(async () => {});
  edit('Draft');
  fireEvent.keyDown(input(), { key: 'Escape' });
  expect(api.command).toHaveBeenCalledExactlyOnceWith('chat', { type: 'abort' });
  chat.rerender(tree('other'));
  await act(async () => {});
  edit('Other draft');
  await finish();
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(input().value).toBe('Other draft');
  expect(localStorage.getItem('pi-draft:other')).toBe('Other draft');
  vi.mocked(api.snapshot).mockResolvedValue({
    sequence: 2,
    metadata: session,
    view: sessionView({ status: 'stopped' }),
  });
  chat.rerender(tree('chat'));
  await act(async () => {});
  expect(input().value).toBe('Steer\n\nNext\n\nDraft');
});

it('clears an unchanged remounted composer when its previous pending send succeeds', async () => {
  const finish = pendingCommand();
  const chat = render(tree('chat'));
  await act(async () => {});
  edit(exactDraft);
  fireEvent.submit(input().closest('form')!);
  expect(api.command).toHaveBeenCalledExactlyOnceWith('chat', {
    type: 'prompt',
    message: exactDraft.trim(),
  });
  chat.rerender(tree('other'));
  await act(async () => {});
  chat.rerender(tree('chat'));
  await act(async () => {});
  expect(input().value).toBe(exactDraft);
  await finish();
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  expect(input().value).toBe('');
  fireEvent.submit(input().closest('form')!);
  expect(api.command).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(1000));
  chat.rerender(tree('other'));
  await act(async () => {});
  chat.rerender(tree('chat'));
  await act(async () => {});
  expect(input().value).toBe('');
});

it.each(['mounted', 'returned', 'away'])(
  'restores an abort before the latest exact draft when %s',
  async (location) => {
    vi.mocked(api.snapshot).mockResolvedValue({
      sequence: 1,
      metadata: session,
      view: sessionView({
        status: 'working',
        queue: { steering: ['  操縦 🧪\n'], followUp: ['次\te\u0301'] },
      }),
    });
    const finish = pendingCommand();
    const chat = render(tree('chat'));
    await act(async () => {});
    edit('Original');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(api.command).toHaveBeenCalledExactlyOnceWith('chat', { type: 'abort' });
    if (location !== 'mounted') {
      chat.rerender(tree('other'));
      await act(async () => {});
      edit('Other draft');
      chat.rerender(tree('chat'));
      await act(async () => {});
    }
    edit(exactDraft);
    if (location === 'away') {
      chat.rerender(tree('other'));
      await act(async () => {});
    }
    await finish();
    const restored = '  操縦 🧪\n\n\n次\te\u0301\n\n' + exactDraft;
    expect(localStorage.getItem('pi-draft:chat')).toBe(restored);
    if (location === 'away') {
      expect(input().value).toBe('Other draft');
      chat.rerender(tree('chat'));
      await act(async () => {});
    }
    expect(input().value).toBe(restored);
    act(() => window.dispatchEvent(new Event('pagehide')));
    act(() => vi.advanceTimersByTime(1000));
    expect(localStorage.getItem('pi-draft:chat')).toBe(restored);
  },
);

it.each([exactDraft, ''])(
  'keeps a remounted newer draft %j when an older send succeeds before debounce',
  async (newer) => {
    const finish = pendingCommand();
    const chat = render(tree('chat'));
    await act(async () => {});
    edit('Original');
    fireEvent.submit(input().closest('form')!);
    chat.rerender(tree('other'));
    await act(async () => {});
    edit('Other draft');
    chat.rerender(tree('chat'));
    await act(async () => {});
    edit(newer);
    await finish();
    expect(input().value).toBe(newer);
    expect(localStorage.getItem('pi-draft:chat')).toBe(newer || null);
    expect(localStorage.getItem('pi-draft:other')).toBe('Other draft');
    act(() => vi.advanceTimersByTime(1000));
    expect(localStorage.getItem('pi-draft:chat')).toBe(newer || null);
  },
);

it.each([
  ['abort', 'mounted'],
  ['abort', 'away'],
  ['abort', 'returned'],
  ['prompt', 'mounted'],
  ['prompt', 'away'],
  ['prompt', 'returned'],
])(
  'does not resurrect a deleted draft after pending %s completes when %s',
  async (type, location) => {
    vi.mocked(api.snapshot).mockResolvedValue({
      sequence: 1,
      metadata: session,
      view: sessionView({
        status: type === 'abort' ? 'working' : 'stopped',
        queue: { steering: ['Steer'], followUp: ['Next'] },
      }),
    });
    const finish = pendingCommand();
    const chat = render(tree('chat'));
    await act(async () => {});
    edit('Original');
    if (type === 'abort') fireEvent.keyDown(input(), { key: 'Escape' });
    else fireEvent.submit(input().closest('form')!);
    expect(api.command).toHaveBeenCalledTimes(1);
    if (location !== 'mounted') {
      chat.rerender(tree('other'));
      await act(async () => {});
      edit('Other draft');
    }
    if (location === 'returned') {
      chat.rerender(tree('chat'));
      await act(async () => {});
    }
    if (location !== 'away') edit(exactDraft);
    act(() => clearConversationDraft('chat'));
    await finish();
    act(() => window.dispatchEvent(new Event('pagehide')));
    act(() => vi.advanceTimersByTime(1000));
    expect(localStorage.getItem('pi-draft:chat')).toBeNull();
    if (location === 'away') {
      expect(input().value).toBe('Other draft');
      expect(localStorage.getItem('pi-draft:other')).toBe('Other draft');
    } else expect(input().value).toBe('');
    chat.rerender(tree('other'));
    await act(async () => {});
    chat.rerender(tree('chat'));
    await act(async () => {});
    expect(input().value).toBe('');
  },
);
