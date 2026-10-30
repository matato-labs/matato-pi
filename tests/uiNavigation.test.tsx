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

it('pages active and archived sessions independently and keeps archives collapsed by default', async () => {
  vi.mocked(api.sessions).mockImplementation(async ({ archived, page }) => ({
    sessions: archived
      ? [{ ...session, id: 'archived', name: 'Archived review', archived_at: '2026-06-16T12:00:00Z' }]
      : [session],
    page,
    page_size: 50,
    total: 101,
  }));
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
  const toggle = screen.getByRole('button', { name: 'Archived sessions' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('link', { name: 'Archived review' })).toBeNull();
  expect(vi.mocked(api.sessions).mock.calls.every(([filters]) => !filters.archived)).toBe(true);
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(api.sessions).toHaveBeenCalledWith(
      { agentId: 1, search: '', archived: true, page: 1 },
      expect.any(AbortSignal),
    ),
  );
  await screen.findByRole('link', { name: 'Archived review' });
  expect(screen.getByRole('link', { name: 'Review' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Next archived' }));
  await waitFor(() =>
    expect(api.sessions).toHaveBeenCalledWith(
      { agentId: 1, search: '', archived: true, page: 2 },
      expect.any(AbortSignal),
    ),
  );
  fireEvent.click(toggle);
  expect(screen.queryByRole('link', { name: 'Archived review' })).toBeNull();
  expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
});

it('moves archived sessions into the bottom section and restores them with Unarchive', async () => {
  let archived = false;
  vi.mocked(api.sessions).mockImplementation(async (filters) => ({
    sessions:
      filters.archived === archived ? [{ ...session, archived_at: archived ? '2026-06-16T12:00:00Z' : null }] : [],
    page: 1,
    page_size: 50,
    total: filters.archived === archived ? 1 : 0,
  }));
  vi.mocked(api.updateSession).mockImplementation(async (_id, attributes) => {
    archived = !!attributes.archived_at;
    return { session: { ...session, archived_at: archived ? '2026-06-16T12:00:00Z' : null } };
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Review' }));
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  await screen.findByText('No sessions yet.');
  fireEvent.click(screen.getByRole('button', { name: 'Archived sessions' }));
  await screen.findByRole('link', { name: 'Review' });
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Review' }));
  fireEvent.click(screen.getByRole('button', { name: 'Unarchive' }));
  await screen.findByText('No archived sessions yet.');
  expect(screen.getByRole('link', { name: 'Review' })).toBeTruthy();
  expect(api.updateSession).toHaveBeenLastCalledWith('chat', { archived_at: null });
});

it('closes archives when switching agents and loads only the selected agent’s archived sessions', async () => {
  vi.mocked(api.sessions).mockImplementation(async (filters) => {
    if (filters.archived && filters.agentId === 1)
      return {
        sessions: [{ ...session, id: 'archived', name: 'Archived review' }],
        page: 1,
        page_size: 50,
        total: 1,
      };
    return { sessions: [], page: 1, page_size: 50, total: 0 };
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Archived sessions' }));
  await screen.findByRole('link', { name: 'Archived review' });
  fireEvent.click(screen.getByRole('link', { name: 'Other Agent' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Archived sessions' }).getAttribute('aria-expanded')).toBe('false'),
  );
  expect(screen.queryByRole('link', { name: 'Archived review' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Archived sessions' }));
  await screen.findByText('No archived sessions yet.');
  expect(api.sessions).toHaveBeenCalledWith(
    { agentId: 2, search: '', archived: true, page: 1 },
    expect.any(AbortSignal),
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
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull());
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(2));
  await screen.findByRole('link', { name: 'Review' });
  fireEvent.click(screen.getByLabelText('Actions for Review'));
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  await waitFor(() =>
    expect(api.updateSession).toHaveBeenCalledWith('chat', { archived_at: expect.stringMatching(/^\d{4}-/) }),
  );
});

it('dismisses the session dropdown with Escape, outside clicks and keyboard focus', async () => {
  mount();
  const trigger = await screen.findByRole('button', { name: 'Actions for Review' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(trigger);
  expect(screen.getByRole('button', { name: 'Pin' })).toBeTruthy();
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(trigger);
  fireEvent.blur(trigger, { relatedTarget: screen.getByRole('button', { name: 'New session' }) });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(api.updateSession).not.toHaveBeenCalled();
});

it('keeps a failed session action visible for retry', async () => {
  vi.mocked(api.updateSession).mockRejectedValueOnce(new Error('Pin failed'));
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Review' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
  await screen.findByText('Pin failed');
  expect(screen.getByRole('button', { name: 'Actions for Review' }).getAttribute('aria-expanded')).toBe('true');
  expect((screen.getByRole('button', { name: 'Pin' }) as HTMLButtonElement).disabled).toBe(false);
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
