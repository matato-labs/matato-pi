// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { api } from '../src/ui/api.js';
import { Conversation } from '../src/ui/screens/conversation.js';
import { socketReads, mockWorkspace, sessionView, TestSocket } from './uiFixtures.js';

const commands = [
  { name: 'skill:omarchy', source: 'skill' },
  { name: 'skill:verify-me', source: 'skill' },
  { name: 'skill:ponytail', source: 'skill' },
];

beforeEach(() => {
  localStorage.clear();
  mockWorkspace();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(readOnly = false) {
  return render(<Conversation id="chat" readOnly={readOnly} onMetadata={() => {}} />);
}

test.each(['stopped', 'interrupted', 'failed'] as const)(
  'typing / in a %s conversation discovers skills without sending a prompt',
  async (status) => {
    vi.mocked(socketReads.snapshot).mockResolvedValue({
      sequence: 1,
      view: sessionView({ status }),
    });
    let finishOpen: () => void = () => {};

    vi.mocked(api.openSession).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishOpen = resolve)),
    );
    mount();

    const input = await screen.findByRole('textbox', { name: 'Message' });

    fireEvent.change(input, { target: { value: 'A plain draft' } });

    expect(api.openSession).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '/' } });
    await screen.findByText('Loading commands…');

    expect(api.openSession).toHaveBeenCalledExactlyOnceWith('chat');

    fireEvent.change(input, { target: { value: '/skill' } });
    vi.mocked(socketReads.snapshot).mockResolvedValue({
      sequence: 2,
      view: sessionView({ status: 'settled', commands }),
    });
    await act(async () => finishOpen());
    await screen.findByRole('option', { name: /\/skill:omarchy/ });

    expect(screen.getByRole('option', { name: /\/skill:verify-me/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /\/skill:ponytail/ })).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe('/skill');
    expect(api.openSession).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: '/skill:ponytail argument' } });
    fireEvent.keyDown(input, { key: 'Tab' });

    expect((input as HTMLTextAreaElement).value).toBe('/skill:ponytail argument');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(api.command).not.toHaveBeenCalled();
  },
);

test('accepts commands discovered after startup through live updates', async () => {
  mount();

  const input = await screen.findByRole('textbox', { name: 'Message' });

  fireEvent.change(input, { target: { value: '/' } });
  await waitFor(() => expect(socketReads.snapshot).toHaveBeenCalledTimes(2));
  act(() =>
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 2,
      change: { fields: { status: 'settled', commands } },
    }),
  );

  expect(screen.getAllByRole('option')).toHaveLength(commands.length);
  expect(api.openSession).toHaveBeenCalledExactlyOnceWith('chat');
  expect(api.command).not.toHaveBeenCalled();
});

test('reports startup failure and retries only after the user enters / again', async () => {
  vi.mocked(api.openSession).mockRejectedValueOnce(new Error('Could not start Pi'));
  mount();

  const input = await screen.findByRole('textbox', { name: 'Message' });

  fireEvent.change(input, { target: { value: '/' } });
  await screen.findByText('Could not start Pi');
  fireEvent.change(input, { target: { value: '/skill' } });

  expect(api.openSession).toHaveBeenCalledTimes(1);
  expect((input as HTMLTextAreaElement).value).toBe('/skill');

  fireEvent.change(input, { target: { value: '' } });
  vi.mocked(socketReads.snapshot).mockResolvedValue({
    sequence: 2,
    view: sessionView({ status: 'settled', commands }),
  });
  fireEvent.change(input, { target: { value: '/' } });
  await screen.findByRole('option', { name: /\/skill:verify-me/ });

  expect(api.openSession).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Could not start Pi')).toBeNull();
  expect(api.command).not.toHaveBeenCalled();
});

test.each([false, true])('restored slash drafts respect readOnly=%s', async (readOnly) => {
  localStorage.setItem('pi-draft:chat', '/skill');
  mount(readOnly);

  if (readOnly) {
    await screen.findByText('This bot is archived. Conversation history is read-only.');

    expect(api.openSession).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  } else {
    await waitFor(() => expect(api.openSession).toHaveBeenCalledExactlyOnceWith('chat'));

    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      '/skill',
    );
  }

  expect(api.command).not.toHaveBeenCalled();
});
