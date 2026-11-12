// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
import { socketReads, agent, mockWorkspace, session } from './uiFixtures.ts';

beforeEach(() => {
  mockWorkspace();
  vi.stubGlobal('innerWidth', 1280);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(path = '/?agent=1') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

it('waits for the initial catalog before offering bot creation', async () => {
  let resolveAgents: (value: { agents: Array<typeof agent> }) => void = () => {};
  vi.mocked(api.agents).mockReturnValueOnce(
    new Promise((resolve) => {
      resolveAgents = resolve;
    }),
  );
  mount('/');

  expect(screen.getByText('Loading bots…')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Create your first bot' })).toBeNull();
  resolveAgents({ agents: [agent] });
  await screen.findByRole('textbox', { name: 'Message' });
  expect(screen.queryByRole('heading', { name: 'Create your first bot' })).toBeNull();
});

it('shows catalog failure and retry in the main area on mobile', async () => {
  vi.stubGlobal('innerWidth', 390);
  vi.mocked(api.agents).mockRejectedValueOnce(new Error('Bots unavailable'));
  mount('/');

  const main = screen.getByRole('main');
  expect(await within(main).findByText('Bots unavailable')).toBeTruthy();
  fireEvent.click(within(main).getByRole('button', { name: 'Retry loading bots' }));
  await screen.findByRole('textbox', { name: 'Message' });
});

it.each([
  ['settled', 'Ready'],
  ['working', 'Working'],
  ['waiting_for_input', 'Waiting for your response'],
  ['retrying', 'Reconnecting'],
  ['compacting', 'Preparing conversation'],
])('omits visible header identity and %s status (%s)', async (status, label) => {
  vi.mocked(socketReads.snapshot).mockResolvedValue({
    sequence: 1,
    view: { status: 'stopped', messages: [] },
    metadata: { ...session, status },
  });
  mount('/sessions/chat');
  const heading = await screen.findByRole('heading', { level: 1, name: 'Review' });
  const header = heading.parentElement!;
  expect(heading.classList.contains('sr-only')).toBe(true);
  expect(within(header).queryByText(label)).toBeNull();
  expect(header.querySelector('.avatar')).toBeNull();
  expect(header.querySelectorAll('h1')).toHaveLength(1);
  expect(within(header).queryByRole('button', { name: 'Rename conversation' })).toBeNull();
});

it('groups agents and sessions on the left and scopes details and automations to the selected agent', async () => {
  mount();

  const sessions = screen.getByRole('complementary', { name: 'Sessions' });
  await screen.findByRole('link', { name: 'Daily review' });
  const context = screen.getByRole('complementary', { name: 'Bot details' });

  await within(sessions).findByRole('link', { name: 'Support Agent' });

  expect(within(sessions).getByRole('link', { name: 'Support Agent' })).toBeTruthy();
  expect(within(sessions).getByRole('link', { name: 'Settings' })).toBeTruthy();
  expect(within(sessions).queryByRole('navigation', { name: 'Automations' })).toBeNull();
  expect(within(context).getByRole('link', { name: 'Daily review' }).getAttribute('href')).toBe(
    '/sessions/chat',
  );
  expect(within(context).getByText('Paused')).toBeTruthy();
  expect(within(context).getByRole('button', { name: 'Edit bot' })).toBeTruthy();
  expect(within(context).queryByRole('link', { name: 'Other job' })).toBeNull();

  fireEvent.click(within(sessions).getByRole('link', { name: 'Other Agent' }));
  await screen.findByRole('link', { name: 'Other job' });

  const updatedContext = screen.getByRole('complementary', { name: 'Bot details' });
  expect(within(updatedContext).getByRole('link', { name: 'Other job' }).textContent).toContain(
    'Every day at 09:00',
  );
  expect(within(updatedContext).queryByRole('link', { name: 'Daily review' })).toBeNull();
});

it('places Main Bots first and keeps Create a bot and Settings available', async () => {
  mount();
  await screen.findByRole('textbox', { name: 'Message' });

  const bots = screen.getByRole('navigation', { name: 'Bots' });

  expect(within(bots).getAllByRole('region')[0]?.getAttribute('aria-label')).toBe('Main Bots');
  expect(within(bots).getByRole('link', { name: 'Create a bot' }).getAttribute('href')).toBe(
    '/agents/new',
  );
  for (const control of [
    within(bots).getByRole('button', { name: 'Add category' }),
    within(bots).getByRole('link', { name: 'Create a bot' }),
  ]) {
    expect(control.getAttribute('aria-label')).toBeTruthy();
    expect(
      control.compareDocumentPosition(within(bots).getAllByRole('region')[0]!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  }
  const settings = screen.getByRole('link', { name: 'Settings' });
  expect(settings.getAttribute('aria-label')).toBe('Settings');
  expect(within(document.getElementById('chat-header')!).queryByText('Stopped')).toBeNull();
});

it('keeps automation deletion confirmation and failure recovery in the details panel', async () => {
  vi.spyOn(api, 'deleteAutomation')
    .mockRejectedValueOnce(new Error('Delete failed'))
    .mockResolvedValue();
  mount();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Actions for automation Daily review' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete automation Daily review' }));

  expect(api.deleteAutomation).not.toHaveBeenCalled();
  expect(
    screen.getByText('Delete this automation? The conversation will be preserved.'),
  ).toBeTruthy();

  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm deletion of automation Daily review' }),
  );
  await screen.findByText('Delete failed');
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm deletion of automation Daily review' }),
  );
  await waitFor(() => expect(api.deleteAutomation).toHaveBeenCalledTimes(2));

  expect(api.deleteAutomation).toHaveBeenLastCalledWith(7);
  expect(api.updateSession).not.toHaveBeenCalled();
});

it('shows the automatically selected agent’s profile and automations on entry', async () => {
  mount('/');

  await screen.findByRole('link', { name: 'Daily review' });
  const context = screen.getByRole('complementary', { name: 'Bot details' });

  expect(within(context).queryByText('Personal bot')).toBeNull();
  expect(within(context).getByRole('button', { name: 'Edit bot' })).toBeTruthy();
  expect(within(context).queryByRole('link', { name: 'Other job' })).toBeNull();
});

it('does not close agent details when the composer handles Escape', async () => {
  mount('/sessions/chat');

  const draft = await screen.findByRole('textbox', { name: 'Message' });

  fireEvent.keyDown(draft, { key: 'Escape' });

  expect(
    screen
      .getByRole('button', { name: 'Bot details and automations' })
      .getAttribute('aria-expanded'),
  ).toBe('true');
});

it('keeps the resized details width when the panel closes and reopens', async () => {
  mount('/sessions/chat');
  await screen.findByRole('link', { name: 'Daily review' });

  const separator = screen.getByRole('separator', { name: 'Resize bot details' });
  const shell = document.getElementById('context-sidebar')!.parentElement!;
  const toggle = screen.getByRole('button', { name: 'Bot details and automations' });

  fireEvent.keyDown(separator, { key: 'ArrowLeft' });
  expect(shell.style.getPropertyValue('--details-width')).toBe('336px');
  fireEvent.click(screen.getByRole('button', { name: 'Close bot details' }));
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(document.getElementById('context-sidebar')!.getAttribute('data-open')).toBe('false');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(shell.style.getPropertyValue('--details-width')).toBe('336px');
  expect(
    screen.getByRole('separator', { name: 'Resize bot details' }).getAttribute('aria-valuenow'),
  ).toBe('336');
});

it.each([899, 900])('matches the drawer breakpoint at %ipx', async (width) => {
  vi.stubGlobal('innerWidth', width);
  mount('/sessions/chat');
  await screen.findByRole('textbox', { name: 'Message' });

  const toggle = screen.getByRole('button', { name: 'Bot details and automations' });

  expect(toggle.getAttribute('aria-expanded')).toBe(String(width >= 900));

  if (width < 900) fireEvent.click(toggle);

  expect(document.querySelector('main')?.getAttribute('aria-hidden')).toBe(String(width < 900));
});

it('collapses panels on narrow windows, contains focus, and restores focus without losing the draft', async () => {
  mount('/sessions/chat');

  const draft = await screen.findByRole('textbox', { name: 'Message' });

  fireEvent.change(draft, { target: { value: 'Keep this draft' } });
  vi.stubGlobal('innerWidth', 390);
  fireEvent(window, new Event('resize'));

  const toggle = screen.getByRole('button', { name: 'Bot details and automations' });

  expect(toggle.getAttribute('aria-expanded')).toBe('false');

  fireEvent.click(toggle);

  const context = screen.getByRole('complementary', { name: 'Bot details' });
  const close = within(context).getByRole('button', { name: 'Close bot details' });

  expect(document.activeElement).toBe(close);

  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });

  expect(document.activeElement).toBe(
    within(context).getByRole('button', { name: 'Actions for automation Daily review' }),
  );

  fireEvent.keyDown(document.activeElement!, { key: 'Tab' });

  expect(document.activeElement).toBe(close);

  fireEvent.keyDown(document, { key: 'Escape' });

  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(toggle);
  expect((draft as HTMLTextAreaElement).value).toBe('Keep this draft');

  fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));

  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add category' }));

  fireEvent.keyDown(document, { key: 'Escape' });

  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open menu' }));
  expect(api.command).not.toHaveBeenCalled();
  expect(socketReads.snapshot).toHaveBeenCalledExactlyOnceWith(session.id, expect.any(AbortSignal));
});
