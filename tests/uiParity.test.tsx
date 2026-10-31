// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.js';
import { api } from '../src/ui/api.js';
import { secretUpdatedAt } from '../src/ui/screens/settings.js';
import { agent, mockWorkspace, TestSocket } from './uiFixtures.js';

beforeEach(mockWorkspace);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

it('redirects a missing agent to the list with an error rather than an editable phantom', async () => {
  mount('/agents/999/edit');
  await screen.findByRole('heading', { name: 'Create an agent' });

  expect(screen.getByText('Agent not found')).toBeTruthy();
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');
});

it('refreshes the archived agent list and preserves history navigation', async () => {
  vi.spyOn(api, 'archiveAgent').mockResolvedValue();
  mount('/agents/1/edit');

  const archive = await screen.findByRole('button', { name: 'Archive' });

  expect(archive.classList.contains('outline')).toBe(true);
  expect(archive.parentElement).toBe(
    screen.getByRole('button', { name: 'Save agent' }).parentElement,
  );

  fireEvent.click(archive);

  expect(api.archiveAgent).not.toHaveBeenCalled();

  vi.mocked(api.agents).mockResolvedValue({
    agents: [{ ...agent, archived_at: '2026-06-16T12:00:00Z' }],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Archive agent' }));
  await screen.findByText('Archived');
  await screen.findByRole('heading', { name: 'Create an agent' });

  expect(api.archiveAgent).toHaveBeenCalledWith(1);
  expect(screen.getByRole('link', { name: /Support Agent.*Archived/ }).getAttribute('href')).toBe(
    '/agents/1/edit',
  );
});

it('requires a fresh credential for a retained revoked connection without echoing old values', async () => {
  vi.spyOn(api, 'connections').mockResolvedValue({
    connections: [
      {
        id: 3,
        provider: 'telegram',
        state: 'disconnected',
        allowed_sender_ids: ['123'],
        allowed_destination_ids: ['-1234'],
        credentials_configured: false,
      },
    ],
  });
  mount('/settings/channels');

  const token = await screen.findByLabelText(/Bot token/);

  expect((token as HTMLInputElement).required).toBe(true);
  expect((token as HTMLInputElement).value).toBe('');
  expect(screen.getByText('Integration revoked. Enter a new bot token to reconnect.')).toBeTruthy();
});

it('unsubscribes the old live session when navigating away', async () => {
  mount('/sessions/chat');
  await screen.findByRole('textbox', { name: 'Message' });

  const socket = TestSocket.instances[0]!;

  fireEvent.click(screen.getByRole('link', { name: 'Manage agents' }));
  await screen.findByRole('heading', { name: 'Agent settings' });
  await waitFor(() => expect(socket.closed).toBe(true));

  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
});

it('does not reconnect an integration that save already connected', async () => {
  vi.spyOn(api, 'connections').mockResolvedValue({ connections: [] });
  vi.spyOn(api, 'saveConnection').mockResolvedValue({
    connection: {
      id: 3,
      provider: 'telegram',
      state: 'connected',
      allowed_sender_ids: ['123'],
      allowed_destination_ids: ['-1234'],
    },
  });
  vi.spyOn(api, 'connect').mockResolvedValue();
  mount('/settings/channels');
  fireEvent.change(await screen.findByLabelText(/Bot token/), {
    target: { value: 'private-token' },
  });
  fireEvent.change(screen.getByLabelText('Target chat ID'), { target: { value: '-1234' } });
  fireEvent.change(screen.getByLabelText(/Allow list/), { target: { value: '123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save and connect' }));
  await screen.findByText('Integration connected.');

  expect(api.connect).not.toHaveBeenCalled();
});

it('shows ISO secret timestamps in UTC regardless of the local timezone', () => {
  vi.stubEnv('TZ', 'America/New_York');

  expect(secretUpdatedAt('2026-06-16T12:00:00.123Z')).toBe('16 Jun 2026, 12:00 UTC');
  expect(secretUpdatedAt('2026-06-16T14:00:00+02:00')).toBe('16 Jun 2026, 12:00 UTC');
});
