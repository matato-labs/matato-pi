// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { api } from '../src/ui/api.js';
import { Conversation } from '../src/ui/screens/conversation.js';
import { mockWorkspace, sessionView } from './uiFixtures.js';

const label = 'Allow global memory changes for this message';
const checkbox = () => screen.getByRole('checkbox', { name: label }) as HTMLInputElement;
const onMetadata = () => {};

beforeEach(() => {
  localStorage.clear();
  mockWorkspace();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function fillAndSend(message: string, name = 'Send') {
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), {
    target: { value: message },
  });
  fireEvent.click(screen.getByRole('button', { name }));
}

it.each(['stopped', 'working'] as const)(
  'sends an explicit grant once, never in the next %s message',
  async (status) => {
    vi.mocked(api.snapshot).mockResolvedValue({ sequence: 1, view: sessionView({ status }) });
    render(<Conversation id="chat" onMetadata={onMetadata} />);
    await screen.findByRole('checkbox', { name: label });
    expect(checkbox().checked).toBe(false);
    fireEvent.click(checkbox());
    await fillAndSend('Grant this message', status === 'working' ? 'Queue' : 'Send');
    expect(checkbox().checked).toBe(false);
    await waitFor(() =>
      expect(api.command).toHaveBeenCalledWith('chat', {
        type: status === 'working' ? 'follow_up' : 'prompt',
        message: 'Grant this message',
        allow_global_memory_write: true,
      }),
    );
    await waitFor(() => expect(checkbox().disabled).toBe(false));
    await fillAndSend('Next message', status === 'working' ? 'Queue' : 'Send');
    await waitFor(() =>
      expect(api.command).toHaveBeenLastCalledWith('chat', {
        type: status === 'working' ? 'follow_up' : 'prompt',
        message: 'Next message',
      }),
    );
    expect(
      Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)),
    ).not.toContain('allow_global_memory_write');
  },
);

it('clears immediately while posting and keeps permission off after failure and retry', async () => {
  let reject: (error: Error) => void = () => {};
  vi.mocked(api.command).mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, rejectRequest) => {
        reject = rejectRequest;
      }),
  );
  render(<Conversation id="chat" onMetadata={onMetadata} />);
  await screen.findByRole('checkbox', { name: label });
  fireEvent.click(checkbox());
  await fillAndSend('Retry me');
  expect(checkbox().checked).toBe(false);
  expect(checkbox().disabled).toBe(true);
  reject(new Error('Submission failed'));
  await screen.findByText('Submission failed');
  expect(checkbox().checked).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(api.command).toHaveBeenLastCalledWith('chat', { type: 'prompt', message: 'Retry me' }),
  );
});

it('clears on conversation change and never stores permission with the draft', async () => {
  const view = render(<Conversation id="chat" onMetadata={onMetadata} />);
  await screen.findByRole('checkbox', { name: label });
  fireEvent.click(checkbox());
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
    target: { value: 'Unsent draft' },
  });
  expect(localStorage.getItem('pi-draft:chat')).toBe('Unsent draft');
  expect(localStorage.length).toBe(1);
  view.rerender(<Conversation id="other" onMetadata={onMetadata} />);
  await waitFor(() => expect(checkbox().checked).toBe(false));
});

it('does not grant permission to text restored by abort', async () => {
  vi.mocked(api.snapshot).mockResolvedValue({
    sequence: 1,
    view: sessionView({
      status: 'working',
      queue: { steering: [], followUp: ['Restored message'] },
    }),
  });
  render(<Conversation id="chat" onMetadata={onMetadata} />);
  const input = await screen.findByRole('textbox', { name: 'Message' });
  fireEvent.click(checkbox());
  fireEvent.keyDown(input, { key: 'Escape' });
  await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe('Restored message'));
  expect(checkbox().checked).toBe(false);
  await waitFor(() => expect(checkbox().disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
  await waitFor(() =>
    expect(api.command).toHaveBeenLastCalledWith('chat', {
      type: 'follow_up',
      message: 'Restored message',
    }),
  );
});

it('resets even when local prompt validation prevents the POST', async () => {
  render(<Conversation id="chat" onMetadata={onMetadata} />);
  await screen.findByRole('checkbox', { name: label });
  fireEvent.click(checkbox());
  await fillAndSend('x'.repeat(100001));
  expect(checkbox().checked).toBe(false);
  expect(api.command).not.toHaveBeenCalled();
  await screen.findByText('Prompt exceeds 100 KB');
});
