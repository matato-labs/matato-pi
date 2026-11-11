// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import { clearConversationDraft } from '../src/ui/hooks/useConversation.ts';
import { Conversation } from '../src/ui/screens/conversation.tsx';
import { socketReads, mockWorkspace, sessionView } from './uiFixtures.ts';

const exactDraft = '  日本語 🧑🏽‍💻 e\u0301 العربية\n\nsecond\tline\n尾\n  ';
const onMetadata = () => {};
const tree = (id: string) => <Conversation key={id} id={id} onMetadata={onMetadata} />;
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
const edit = (value: string) => fireEvent.change(input(), { target: { value } });

function pendingCommand() {
  let complete!: () => void;
  vi.mocked(api.command).mockReturnValueOnce(new Promise<void>((resolve) => (complete = resolve)));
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

it.each(['Original', exactDraft, ''])(
  'completes a pending send after switch-return without replacing newer input %j',
  async (latest) => {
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
    if (latest !== 'Original') edit(latest);
    await finish();
    const expected = latest === 'Original' ? '' : latest;
    expect(input().value).toBe(expected);
    act(() => vi.advanceTimersByTime(1000));
    expect(localStorage.getItem('pi-draft:chat')).toBe(expected || null);
    expect(localStorage.getItem('pi-draft:other')).toBe('Other draft');
    if (!expected) {
      fireEvent.submit(input().closest('form')!);
      expect(api.command).toHaveBeenCalledTimes(1);
    }
  },
);

it.each([false, true])(
  'restores aborted queues to the latest draft with editor mounted=%s',
  async (mounted) => {
    vi.mocked(socketReads.snapshot).mockResolvedValue({
      sequence: 1,
      view: sessionView({ status: 'working', queue: { steering: ['Steer'], followUp: ['Next'] } }),
    });
    const finish = pendingCommand();
    const chat = render(tree('chat'));
    await act(async () => {});
    edit('Original');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(api.command).toHaveBeenCalledExactlyOnceWith('chat', { type: 'abort' });
    edit(exactDraft);
    chat.rerender(tree('other'));
    await act(async () => {});
    edit('Other draft');
    if (mounted) {
      chat.rerender(tree('chat'));
      await act(async () => {});
      edit(exactDraft + 'new');
    }
    await finish();
    const expected = 'Steer\n\nNext\n\n' + exactDraft + (mounted ? 'new' : '');
    expect(localStorage.getItem('pi-draft:chat')).toBe(expected);
    if (!mounted) {
      expect(input().value).toBe('Other draft');
      chat.rerender(tree('chat'));
      await act(async () => {});
    }
    expect(input().value).toBe(expected);
  },
);

it('does not resurrect a deleted draft when an abort completes after leaving the chat', async () => {
  vi.mocked(socketReads.snapshot).mockResolvedValue({
    sequence: 1,
    view: sessionView({ status: 'working', queue: { steering: ['Steer'], followUp: ['Next'] } }),
  });
  const finish = pendingCommand();
  const chat = render(tree('chat'));
  await act(async () => {});
  edit('Original');
  fireEvent.keyDown(input(), { key: 'Escape' });
  chat.rerender(tree('other'));
  await act(async () => {});
  edit('Other draft');
  act(() => clearConversationDraft('chat'));
  await finish();
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  expect(localStorage.getItem('pi-draft:other')).toBe('Other draft');
});
