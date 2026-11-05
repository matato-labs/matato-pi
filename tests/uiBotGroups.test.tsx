// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.js';
import { api } from '../src/ui/api.js';
import { agent, mockWorkspace } from './uiFixtures.js';

beforeEach(() => {
  mockWorkspace();
  vi.mocked(api.botGroups).mockResolvedValue({ groups: [{ id: 3, name: 'Work' }] });
  vi.mocked(api.agents).mockResolvedValue({
    agents: [
      { ...agent, is_main: true },
      { ...agent, id: 2, name: 'Writer', bot_group_id: 3 },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
}

it('shows main bots first and collapses a category without losing its assignment', async () => {
  mount();
  const writer = await screen.findByRole('link', { name: 'Writer' });
  const main = screen.getByRole('region', { name: 'Main Bots' });

  expect(within(main).getByRole('heading', { name: 'Main Bots' }).textContent).toBe('Main Bots');
  expect(screen.getByRole('button', { name: 'Work' }).textContent).toBe('Work');
  expect(screen.getByRole('button', { name: 'Ungrouped' }).textContent).toBe('Ungrouped');
  expect(within(main).getByRole('link', { name: 'Support Agent' })).toBeTruthy();
  expect(main.compareDocumentPosition(writer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Work' }));
  expect(screen.queryByRole('link', { name: 'Writer' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Work' }));
  expect(screen.getByRole('link', { name: 'Writer' })).toBeTruthy();
});

it('creates a category inline and keeps the input after a server error', async () => {
  vi.spyOn(api, 'createBotGroup')
    .mockRejectedValueOnce(new Error('Category already exists'))
    .mockResolvedValueOnce({ group: { id: 4, name: 'Personal' } });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Add category' }));
  const input = screen.getByRole('textbox', { name: 'Category name' });
  fireEvent.change(input, { target: { value: 'Personal' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await screen.findByText('Category already exists');
  expect((input as HTMLInputElement).value).toBe('Personal');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Category name' })).toBeNull());
  expect(api.createBotGroup).toHaveBeenLastCalledWith('Personal');
});

it('moves bots with the accessible select and preserves the list on failure', async () => {
  vi.spyOn(api, 'moveBot').mockRejectedValue(new Error('Move failed'));
  mount();
  fireEvent.click(await screen.findByLabelText('Move Writer'));
  fireEvent.change(screen.getByRole('combobox', { name: 'Move Writer to' }), {
    target: { value: 'main' },
  });
  await screen.findByText('Move failed');
  expect(api.moveBot).toHaveBeenCalledWith(2, null, true);
  expect(
    within(screen.getByRole('region', { name: 'Work' })).getByRole('link', { name: 'Writer' }),
  ).toBeTruthy();
});

it('moves a bot between categories, Main Bots, and Ungrouped after each successful refresh', async () => {
  let current = { ...agent, name: 'Writer', bot_group_id: 3 as number | null };
  vi.mocked(api.botGroups).mockResolvedValue({
    groups: [
      { id: 3, name: 'Work' },
      { id: 4, name: 'Personal' },
    ],
  });
  vi.mocked(api.agents).mockImplementation(async () => ({ agents: [current] }));
  vi.spyOn(api, 'moveBot').mockImplementation(async (_id, bot_group_id, is_main) => {
    current = { ...current, bot_group_id, is_main };
    return { agent: current };
  });
  mount();
  await screen.findByRole('link', { name: 'Writer' });

  for (const [destination, section, groupId, main] of [
    ['4', 'Personal', 4, false],
    ['main', 'Main Bots', null, true],
    ['ungrouped', 'Ungrouped', null, false],
  ] as const) {
    fireEvent.click(screen.getByLabelText('Move Writer'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Move Writer to' }), {
      target: { value: destination },
    });
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: section })).getByRole('link', { name: 'Writer' }),
      ).toBeTruthy(),
    );
    expect(screen.getAllByRole('link', { name: 'Writer' })).toHaveLength(1);
    expect(current.bot_group_id).toBe(groupId);
    expect(current.is_main).toBe(main);
  }
});

it('drops a bot onto a collapsed category and ignores foreign drag data', async () => {
  vi.spyOn(api, 'moveBot').mockResolvedValue({ agent });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Work' }));
  const target = screen.getByRole('region', { name: 'Work' });
  fireEvent.drop(target, { dataTransfer: { getData: () => '' } });
  expect(api.moveBot).not.toHaveBeenCalled();
  fireEvent.drop(target, { dataTransfer: { getData: () => '1' } });
  await waitFor(() => expect(api.moveBot).toHaveBeenCalledWith(1, 3, false));
});
