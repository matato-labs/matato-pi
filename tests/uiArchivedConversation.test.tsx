// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import { Conversation } from '../src/ui/screens/conversation.tsx';
import { socketReads, mockWorkspace, session, sessionView } from './uiFixtures.ts';

beforeEach(mockWorkspace);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('archived history retains dialog and stop controls for already admitted work', async () => {
  vi.mocked(socketReads.snapshot).mockResolvedValue({
    sequence: 1,
    metadata: session,
    view: sessionView({
      status: 'waiting_for_input',
      dialog: { id: 'pending', method: 'confirm', title: 'Finish existing work?' },
    }),
  });
  render(<Conversation id="chat" readOnly onMetadata={() => {}} />);
  await screen.findByText('This bot is archived. Conversation history is read-only.');

  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  await waitFor(() =>
    expect(api.respond).toHaveBeenCalledWith('chat', {
      type: 'extension_ui_response',
      id: 'pending',
      confirmed: true,
    }),
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Stop' }).hasAttribute('disabled')).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  await waitFor(() => expect(api.stopSession).toHaveBeenCalledWith('chat'));

  expect(api.command).not.toHaveBeenCalled();
});
