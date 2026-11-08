// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import { Conversation } from '../src/ui/screens/conversation.tsx';
import { mockWorkspace, TestSocket } from './uiFixtures.ts';

const exactDraft = '  日本語 🧑🏽‍💻 e\u0301 العربية\n\nsecond\tline\n尾\n  ';
const onMetadata = () => {};
const tree = (id: string) => <Conversation key={id} id={id} onMetadata={onMetadata} />;
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
const edit = (value: string) => fireEvent.change(input(), { target: { value } });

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

it('keeps the exact first draft after switching chats, sending in the second, and returning', async () => {
  const chat = render(tree('chat'));
  await act(async () => {});
  edit(exactDraft);
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  chat.rerender(tree('other'));
  await act(async () => {});
  expect(input().value).toBe('');
  edit('Send from the other bot');
  fireEvent.submit(input().closest('form')!);
  await act(async () => {});
  expect(api.command).toHaveBeenCalledExactlyOnceWith('other', {
    type: 'prompt',
    message: 'Send from the other bot',
  });
  expect(input().value).toBe('');
  chat.rerender(tree('chat'));
  await act(async () => {});
  expect(input().value).toBe(exactDraft);
  expect(localStorage.getItem('pi-draft:chat')).toBe(exactDraft);
  expect(localStorage.getItem('pi-draft:other')).toBeNull();
});

it('flushes a pending draft on pagehide and restores it on remount', async () => {
  const chat = render(tree('chat'));
  await act(async () => {});
  edit(exactDraft);
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(localStorage.getItem('pi-draft:chat')).toBe(exactDraft);
  chat.unmount();
  render(tree('chat'));
  await act(async () => {});
  expect(input().value).toBe(exactDraft);
});

it('keeps slash input while live notices and answers update the memoized transcript', async () => {
  render(tree('chat'));
  await act(async () => {});
  edit('/pl 日本語\n🧪');
  await act(async () => {});
  expect(api.openSession).toHaveBeenCalledExactlyOnceWith('chat');
  act(() =>
    TestSocket.instances.at(-1)!.emit({
      type: 'change',
      sequence: 2,
      change: {
        fields: {
          commands: [{ name: 'plan', description: 'Plan carefully' }],
          notices: [{ type: 'warning', message: 'Live warning' }],
        },
        messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Live answer' }] }],
      },
    }),
  );
  expect(screen.getByText('Live warning').getAttribute('role')).toBe('status');
  expect(screen.getByText('Live answer')).toBeTruthy();
  expect(input().value).toBe('/pl 日本語\n🧪');
  fireEvent.keyDown(input(), { key: 'Tab' });
  expect(input().value).toBe('/plan 日本語\n🧪');
});
