// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import { api } from '../../../src/ui/api.ts';

import { Automations, SessionSidebar } from '../../../src/ui/components/navigation.tsx';
import { agent, automation, workspace } from '../../support/ui/fixtures.ts';
import { staticUi } from '../../support/ui/render.tsx';

it('renders enabled and paused automations belonging to the selected bot', () => {
  const state = workspace({ id: 'daily-brief' });
  state.catalog.automations = [
    automation(),
    automation({
      id: 2,
      job_name: 'Weekend check',
      session_id: 'weekend',
      enabled: false,
      schedule: '0 10 * * 6',
    }),
    automation({ id: 3, agent_id: 2, job_name: 'Other bot job' }),
  ];
  expect(staticUi(<Automations state={state} />)).toMatchSnapshot();
});

it('cancels then confirms direct automation deletion and explains conversation preservation', async () => {
  const state = workspace();
  const { rerender } = render(<Automations state={state} />, { wrapper: MemoryRouter });
  const deleteAutomation = vi.spyOn(api, 'deleteAutomation').mockImplementation(async (id) => {
    state.catalog.automations = state.catalog.automations.filter((job) => job.id !== id);
  });
  state.refresh = () => rerender(<Automations state={state} />);

  fireEvent.click(screen.getByRole('button', { name: 'Delete automation Daily travel brief' }));
  expect(screen.getByText(/The conversation will be preserved/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel deletion' }));
  expect(deleteAutomation).not.toHaveBeenCalled();
  expect(state.catalog.automations).toEqual([automation()]);
  expect(screen.getByRole('link', { name: 'Daily travel brief' })).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Delete automation Daily travel brief' }),
  );

  fireEvent.click(screen.getByRole('button', { name: 'Delete automation Daily travel brief' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm deletion of automation Daily travel brief' }),
  );
  await screen.findByText('Automation deleted. The conversation was preserved.');
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: 'Daily travel brief' })).toBeNull(),
  );
  expect(deleteAutomation).toHaveBeenCalledWith(1);
});

it('does not delete an already deleted automation while the catalog refresh is delayed', async () => {
  const state = workspace();
  const stored = new Map([[1, automation()]]);
  let complete = () => {};
  const response = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const deleteAutomation = vi.spyOn(api, 'deleteAutomation').mockImplementation(async (id) => {
    if (!stored.delete(id)) throw new Error('Automation not found');
    await response;
  });
  render(<Automations state={state} />, { wrapper: MemoryRouter });

  fireEvent.click(screen.getByRole('button', { name: 'Delete automation Daily travel brief' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm deletion of automation Daily travel brief' }),
  );
  const pending = screen.getByRole('button', {
    name: 'Confirm deletion of automation Daily travel brief',
  }) as HTMLButtonElement;
  expect(pending.disabled).toBe(true);
  fireEvent.click(pending);
  expect(deleteAutomation).toHaveBeenCalledTimes(1);
  await act(async () => complete());
  await screen.findByText('Automation deleted. The conversation was preserved.');
  expect(stored.size).toBe(0);

  const confirm = screen.queryByRole('button', {
    name: 'Confirm deletion of automation Daily travel brief',
  });
  await act(async () => {
    if (confirm) fireEvent.click(confirm);
  });

  expect(deleteAutomation).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('link', { name: 'Daily travel brief' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Delete automation Daily travel brief' })).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps an automation available for retry when deletion fails', async () => {
  const state = workspace();
  const deleteAutomation = vi
    .spyOn(api, 'deleteAutomation')
    .mockRejectedValueOnce(new Error('Offline'));
  render(<Automations state={state} />, { wrapper: MemoryRouter });

  fireEvent.click(screen.getByRole('button', { name: 'Delete automation Daily travel brief' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm deletion of automation Daily travel brief' }),
  );

  expect((await screen.findByRole('alert')).textContent).toContain('Offline');
  expect(state.catalog.automations).toEqual([automation()]);
  expect(screen.getByRole('link', { name: 'Daily travel brief' })).toBeTruthy();
  deleteAutomation.mockResolvedValueOnce();
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm deletion of automation Daily travel brief' }),
  );
  await screen.findByText('Automation deleted. The conversation was preserved.');
  expect(screen.queryByRole('link', { name: 'Daily travel brief' })).toBeNull();
});

it('renders the empty automation guidance', () => {
  const state = workspace();
  state.catalog.automations = [];
  expect(staticUi(<Automations state={state} />)).toMatchSnapshot();
});

it('renders archived automation navigation without edit controls', () => {
  expect(
    staticUi(<Automations state={workspace({ selected: agent({ archived_at: '2026-01-01' }) })} />),
  ).toMatchSnapshot();
});

it('renders the open session sidebar with catalog feedback', async () => {
  const state = workspace();
  state.catalog.error = 'Could not refresh bots.';
  state.drawer.open = true;
  expect(staticUi(<SessionSidebar state={state} />)).toMatchSnapshot();

  state.refresh = () => rerender(<SessionSidebar state={state} />);
  const { rerender } = render(<SessionSidebar state={state} />, { wrapper: MemoryRouter });
  vi.spyOn(api, 'createBotGroup').mockImplementation(async (name) => {
    const group = { id: 2, name };
    state.catalog.groups = [...state.catalog.groups, group];
    return { group };
  });

  expect(screen.getByRole('link', { name: 'Create a bot' }).getAttribute('href')).toBe(
    '/agents/new',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
  const input = screen.getByRole('textbox', { name: 'Category name' });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: '  Weekend trips  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));

  expect(await screen.findByRole('button', { name: 'Weekend trips' })).toBeTruthy();
  expect(state.catalog.groups).toEqual([
    { id: 1, name: 'Research' },
    { id: 2, name: 'Weekend trips' },
  ]);
  expect(screen.queryByRole('textbox', { name: 'Category name' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Add category' })).toBeTruthy();
});
