// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../src/ui/App.js';
import { api } from '../src/ui/api.js';
import { agentInitials } from '../src/ui/components/navigation.js';
import { agent, mockWorkspace, session } from './uiFixtures.js';

beforeEach(mockWorkspace);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function mount(path = '/?agent=1') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

it('pages beyond a hundred sessions and resets pagination when archived mode changes', async () => {
  vi.mocked(api.sessions).mockResolvedValue({ sessions: [session], page: 1, page_size: 50, total: 101 });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
  await waitFor(() =>
    expect(api.sessions).toHaveBeenCalledWith(
      { agentId: 1, search: '', archived: false, page: 2 },
      expect.any(AbortSignal),
    ),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
  await waitFor(() =>
    expect(api.sessions).toHaveBeenCalledWith(
      { agentId: 1, search: '', archived: false, page: 3 },
      expect.any(AbortSignal),
    ),
  );
  expect(((await screen.findByRole('button', { name: 'Next' })) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Show archived' }));
  await waitFor(() =>
    expect(api.sessions).toHaveBeenCalledWith(
      { agentId: 1, search: '', archived: true, page: 1 },
      expect.any(AbortSignal),
    ),
  );
});

it('pins and archives only the selected conversation through metadata updates', async () => {
  mount();
  await screen.findByRole('link', { name: 'Review' });
  fireEvent.click(screen.getByLabelText('Actions for Review'));
  fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
  await waitFor(() =>
    expect(api.updateSession).toHaveBeenCalledWith('chat', { pinned_at: expect.stringMatching(/^\d{4}-/) }),
  );
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(2));
  await screen.findByRole('link', { name: 'Review' });
  fireEvent.click(screen.getByLabelText('Actions for Review'));
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  await waitFor(() =>
    expect(api.updateSession).toHaveBeenCalledWith('chat', { archived_at: expect.stringMatching(/^\d{4}-/) }),
  );
});

it('opens/closes the mobile drawer and prevents new sessions for archived agents', async () => {
  vi.mocked(api.agents).mockResolvedValue({ agents: [{ ...agent, archived_at: '2026-06-16T12:00:00Z' }] });
  mount();
  await screen.findByText('This agent is archived. Existing conversations are preserved.');
  expect((screen.getByRole('button', { name: 'New conversation' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
  expect(document.getElementById('mobile-menu-button')?.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(document.getElementById('mobile-menu-button')?.getAttribute('aria-expanded')).toBe('false');
  expect(api.createSession).not.toHaveBeenCalled();
  expect(agentInitials({ name: 'Renamed Agent Extra', avatar_ref: null })).toBe('RA');
  expect(agentInitials({ name: 'New', avatar_ref: 'Pi' })).toBe('PI');
});
