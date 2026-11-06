// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';

import { App } from '../src/ui/App.js';
import { api, type SessionRecord } from '../src/ui/api.js';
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

it('opens the first agent automatically and reuses one conversation when switching agents', async () => {
  mount('/');
  await screen.findByRole('textbox', { name: 'Message' });

  expect(api.createSession).toHaveBeenCalledExactlyOnceWith(1);
  expect(screen.getByRole('navigation', { name: 'Bots' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Support Agent' }).textContent).toContain(
    'Support Agent',
  );
  expect(screen.getByRole('link', { name: 'Other Agent' }).textContent).toContain('Other Agent');
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(api.sessions).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('link', { name: 'Other Agent' }));
  await waitFor(() => expect(api.snapshot).toHaveBeenCalledWith('other', expect.any(AbortSignal)));

  expect(screen.getByRole('link', { name: 'Other Agent' }).getAttribute('aria-current')).toBe(
    'page',
  );

  fireEvent.click(screen.getByRole('link', { name: 'Support Agent' }));
  await screen.findByRole('heading', { name: 'Review' });

  expect(vi.mocked(api.createSession).mock.calls).toEqual([[1], [2], [1]]);
  expect(screen.queryByRole('link', { name: 'Unassigned conversations' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'New conversation' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'New session' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Archived sessions' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Actions for Review' })).toBeNull();
  expect(api.openSession).not.toHaveBeenCalled();
});

it('offers Create a bot in an empty app and never requests a botless session', async () => {
  vi.mocked(api.agents).mockResolvedValue({ agents: [] });
  mount('/');

  const links = await screen.findAllByRole('link', { name: 'Create a bot' });

  expect(links.every((link) => link.getAttribute('href') === '/agents/new')).toBe(true);
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  expect(api.createSession).not.toHaveBeenCalled();
  expect(api.sessions).not.toHaveBeenCalled();
});

it('reports a canonical conversation failure and retries for the same agent', async () => {
  vi.mocked(api.createSession).mockRejectedValueOnce(new Error('Conversation unavailable'));
  mount();
  await screen.findByRole('alert');

  expect(screen.getByText('Conversation unavailable')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Retry conversation' }));
  await screen.findByRole('textbox', { name: 'Message' });

  expect(vi.mocked(api.createSession).mock.calls).toEqual([[1], [1]]);
});

it('ignores a late response from the previous selected agent', async () => {
  let finish: ((value: { session: SessionRecord }) => void) | undefined;

  vi.mocked(api.createSession).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mount();
  fireEvent.click(await screen.findByRole('link', { name: 'Other Agent' }));
  await screen.findByRole('heading', { name: 'Other conversation' });
  finish?.({ session });
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Other conversation' })).toBeTruthy(),
  );

  expect(api.snapshot).not.toHaveBeenCalledWith('chat', expect.any(AbortSignal));
});

it('keeps archived agents in the bot list and opens read-only history without Pi controls', async () => {
  vi.mocked(api.agents).mockResolvedValue({
    agents: [{ ...agent, archived_at: '2026-06-16T12:00:00Z' }],
  });
  mount('/');
  await screen.findByText('This bot is archived. Conversation history is read-only.');

  expect(screen.getByRole('link', { name: 'Support Agent' }).getAttribute('title')).toBe(
    'Support Agent (archived)',
  );
  expect(screen.getByText('First reply')).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Rename conversation' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Actions for automation Daily review' })).toBeNull();
  expect(api.createSession).toHaveBeenCalledExactlyOnceWith(1);
  expect(api.openSession).not.toHaveBeenCalled();
  expect(api.command).not.toHaveBeenCalled();
});

it('keeps rename and preserves its input after failure', async () => {
  vi.mocked(api.updateSession)
    .mockRejectedValueOnce(new Error('Rename failed'))
    .mockResolvedValue({ session: { ...session, name: 'Renamed' } });
  mount('/sessions/chat');
  fireEvent.click(await screen.findByRole('button', { name: 'Rename conversation' }));

  const input = screen.getByRole('textbox', { name: 'Conversation name' });

  fireEvent.change(input, { target: { value: 'Renamed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
  await screen.findByText('Rename failed');

  expect((input as HTMLInputElement).value).toBe('Renamed');

  fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
  await screen.findByRole('heading', { name: 'Renamed' });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Rename conversation' }),
    ),
  );

  expect(api.updateSession).toHaveBeenLastCalledWith('chat', { name: 'Renamed' });
  expect(api.createSession).not.toHaveBeenCalled();
});

it('locks Rename while saving and retains the submitted input when saving fails', async () => {
  let reject = (_error: Error) => {};
  vi.mocked(api.updateSession).mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  mount('/sessions/chat');
  const draft = await screen.findByRole('textbox', { name: 'Message' });
  fireEvent.change(draft, { target: { value: 'Keep my message' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rename conversation' }));
  const input = screen.getByRole('textbox', { name: 'Conversation name' }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'Submitted name' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
  expect(input.disabled).toBe(true);
  const cancel = screen.getByRole('button', { name: 'Cancel rename' }) as HTMLButtonElement;
  expect(cancel.disabled).toBe(true);
  await userEvent.type(input, 'Discarded newer text');
  fireEvent.click(cancel);
  expect(input.isConnected).toBe(true);
  expect(input.value).toBe('Submitted name');
  reject(new Error('Rename failed'));
  await screen.findByText('Rename failed');
  expect(input.disabled).toBe(false);
  expect(cancel.disabled).toBe(false);
  expect(input.value).toBe('Submitted name');
  expect((draft as HTMLTextAreaElement).value).toBe('Keep my message');
  expect(api.updateSession).toHaveBeenCalledExactlyOnceWith('chat', { name: 'Submitted name' });
});

it('restores Rename focus after cancellation without changing the conversation or draft', async () => {
  mount('/sessions/chat');
  const draft = await screen.findByRole('textbox', { name: 'Message' });
  fireEvent.change(draft, { target: { value: 'Keep this draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rename conversation' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Conversation name' }), {
    target: { value: 'Discard this name' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel rename' }));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Rename conversation' }),
    ),
  );
  expect(screen.getByRole('heading', { name: 'Review' })).toBeTruthy();
  expect((draft as HTMLTextAreaElement).value).toBe('Keep this draft');
  expect(api.updateSession).not.toHaveBeenCalled();
});

it('closes the automation menu on the first Escape even while its tooltip is hovered', async () => {
  vi.stubGlobal('innerWidth', 390);
  mount('/sessions/chat');
  await screen.findByRole('textbox', { name: 'Message' });
  const details = screen.getByRole('button', { name: 'Bot details and automations' });
  fireEvent.click(details);
  const trigger = screen.getByRole('button', { name: 'Actions for automation Daily review' });
  fireEvent.mouseEnter(trigger);
  fireEvent.click(trigger);
  expect(screen.getByRole('tooltip')).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Delete automation Daily review' }), {
    key: 'Escape',
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(details.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(trigger);
});

it('focuses safe cancellation and restores Delete after the confirmation unmounts', async () => {
  const remove = vi.spyOn(api, 'deleteAutomation').mockResolvedValue();
  mount('/sessions/chat');
  const trigger = await screen.findByRole('button', {
    name: 'Actions for automation Daily review',
  });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Delete automation Daily review' }));
  const cancel = screen.getByRole('button', { name: 'Cancel deletion' });
  expect(document.activeElement).toBe(cancel);
  fireEvent.blur(cancel, { relatedTarget: null });
  fireEvent.click(cancel);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Delete automation Daily review' }),
    ),
  );
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect(remove).not.toHaveBeenCalled();
});

it('dismisses automation actions with Escape, outside clicks and keyboard focus', async () => {
  mount();

  const trigger = await screen.findByRole('button', {
    name: 'Actions for automation Daily review',
  });

  fireEvent.click(trigger);

  expect(screen.getByRole('button', { name: 'Delete automation Daily review' })).toBeTruthy();

  fireEvent.keyDown(screen.getByRole('button', { name: 'Delete automation Daily review' }), {
    key: 'Escape',
  });

  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);

  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);

  expect(trigger.getAttribute('aria-expanded')).toBe('false');

  fireEvent.click(trigger);
  fireEvent.blur(trigger, { relatedTarget: screen.getByRole('link', { name: 'Other Agent' }) });

  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(api.updateSession).not.toHaveBeenCalled();
});

it('dismisses the automation menu without dismissing the mobile details drawer', async () => {
  vi.stubGlobal('innerWidth', 390);
  mount();
  await screen.findByRole('textbox', { name: 'Message' });
  const details = screen.getByRole('button', { name: 'Bot details and automations' });
  fireEvent.click(details);
  const trigger = screen.getByRole('button', { name: 'Actions for automation Daily review' });
  fireEvent.click(trigger);
  const remove = screen.getByRole('button', { name: 'Delete automation Daily review' });
  remove.focus();
  fireEvent.keyDown(remove, { key: 'Escape' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(details.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(trigger);
});

it('opens/closes the mobile drawer and retains avatar initials', async () => {
  mount();
  await screen.findByRole('textbox', { name: 'Message' });
  fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));

  expect(document.getElementById('mobile-menu-button')?.getAttribute('aria-expanded')).toBe('true');

  fireEvent.keyDown(document, { key: 'Escape' });

  expect(document.getElementById('mobile-menu-button')?.getAttribute('aria-expanded')).toBe(
    'false',
  );
  expect(agentInitials({ name: 'Renamed Agent Extra', avatar_ref: null })).toBe('RA');
  expect(agentInitials({ name: 'New', avatar_ref: 'Pi' })).toBe('PI');
});
