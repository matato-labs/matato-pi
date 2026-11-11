// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
import { agent, mockWorkspace } from './uiFixtures.ts';

beforeEach(() => {
  localStorage.clear();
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

function mount(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

it('shows main bots first without a visible heading and preserves category behavior', async () => {
  mount();
  const writer = await screen.findByRole('link', { name: 'Writer' });
  const main = screen.getByRole('region', { name: 'Main Bots' });

  expect(within(main).queryByRole('heading')).toBeNull();
  expect(within(main).queryByText('Main Bots')).toBeNull();
  expect(screen.getByRole('button', { name: 'Work' }).textContent).toBe('Work');
  expect(screen.getByRole('button', { name: 'Work' }).querySelector('span')?.className).toBe('');
  expect(screen.queryByRole('link', { name: 'New bot' })).toBeNull();
  const create = screen.getByRole('link', { name: 'Create a bot' });
  expect(create.closest('#session-sidebar')).toBeTruthy();
  expect(create.querySelector('span')?.className).toBe('hidden');
  expect(create.className).not.toContain('pointer:coarse');
  expect(screen.getByRole('button', { name: 'Ungrouped' }).textContent).toBe('Ungrouped');
  expect(within(main).getByRole('link', { name: 'Support Agent' })).toBeTruthy();
  expect(main.compareDocumentPosition(writer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByLabelText('Move Writer')).toBeNull();
  expect(
    within(screen.getByRole('navigation', { name: 'Bots' })).queryByRole('combobox'),
  ).toBeNull();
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
  for (const name of ['Add', 'Cancel category']) {
    const button = screen.getByRole('button', { name });
    expect(button.closest('#session-sidebar')).toBeTruthy();
    expect(button.querySelector('span')?.className).toBe('hidden');
    expect(button.className).not.toContain('pointer:coarse');
  }
  fireEvent.change(input, { target: { value: 'Personal' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await screen.findByText('Category already exists');
  expect((input as HTMLInputElement).value).toBe('Personal');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Category name' })).toBeNull());
  expect(api.createBotGroup).toHaveBeenLastCalledWith('Personal');
});

it('cancels the compact category form without saving', async () => {
  const create = vi.spyOn(api, 'createBotGroup');
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Add category' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Category name' }), {
    target: { value: 'Discard' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel category' }));
  expect(screen.queryByRole('textbox', { name: 'Category name' })).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it('recovers from a failed category move without changing the category or unsaved fields', async () => {
  vi.spyOn(api, 'saveAgent');
  vi.spyOn(api, 'moveBot')
    .mockRejectedValueOnce(new Error('Move failed'))
    .mockResolvedValueOnce({ agent: { ...agent, id: 2, is_main: true } });
  mount('/agents/2/edit');
  const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Category' });
  await waitFor(() => expect(select.disabled).toBe(false));
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
    target: { value: 'Unsaved name' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'Instructions' }), {
    target: { value: 'Unsaved instructions' },
  });
  fireEvent.change(select, { target: { value: 'main' } });
  await screen.findByText('Move failed');
  expect(select.value).toBe('3');
  fireEvent.change(select, { target: { value: 'main' } });
  await screen.findByText('Category saved.');
  expect(select.value).toBe('main');
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe(
    'Unsaved name',
  );
  expect((screen.getByRole('textbox', { name: 'Instructions' }) as HTMLTextAreaElement).value).toBe(
    'Unsaved instructions',
  );
  expect(api.saveAgent).not.toHaveBeenCalled();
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
  let view = mount('/agents/1/edit');

  for (const [destination, section, groupId, main] of [
    ['4', 'Personal', 4, false],
    ['main', 'Main Bots', null, true],
    ['ungrouped', 'Ungrouped', null, false],
  ] as const) {
    const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Category' });
    await waitFor(() => expect(select.disabled).toBe(false));
    expect(within(select).getByRole('option', { name: section })).toBeTruthy();
    fireEvent.change(select, { target: { value: destination } });
    await screen.findByText('Category saved.');
    expect(current.bot_group_id).toBe(groupId);
    expect(current.is_main).toBe(main);
    view.unmount();
    view = mount('/agents/1/edit');
    await waitFor(() =>
      expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Category' }).value).toBe(
        destination,
      ),
    );
  }
});

it('loads categories with retry and disables moves until loading succeeds', async () => {
  vi.mocked(api.botGroups).mockRejectedValueOnce(new Error('Categories unavailable'));
  mount('/agents/2/edit');
  await screen.findByText('Categories unavailable');
  const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Category' });
  expect(select.disabled).toBe(true);
  expect(select.value).toBe('3');
  fireEvent.click(screen.getByRole('button', { name: 'Retry categories' }));
  await waitFor(() => expect(select.disabled).toBe(false));
  expect(within(select).getByRole('option', { name: 'Work' })).toBeTruthy();
});

it('blocks Save and Delete during a move, and blocks moves during profile Save', async () => {
  let finishMove: (value: { agent: typeof agent }) => void = () => {};
  let finishSave: (value: { agent: typeof agent }) => void = () => {};
  vi.spyOn(api, 'moveBot').mockImplementation(
    () =>
      new Promise((resolve) => {
        finishMove = resolve;
      }),
  );
  vi.spyOn(api, 'saveAgent').mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSave = resolve;
      }),
  );
  vi.spyOn(api, 'deleteAgent');
  mount('/agents/2/edit');
  const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Category' });
  await waitFor(() => expect(select.disabled).toBe(false));
  fireEvent.change(select, { target: { value: 'main' } });
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save bot' });
  const remove = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete' });
  expect(save.disabled).toBe(true);
  expect(remove.disabled).toBe(true);
  fireEvent.submit(save.closest('form')!);
  fireEvent.change(select, { target: { value: 'ungrouped' } });
  expect(api.saveAgent).not.toHaveBeenCalled();
  expect(api.moveBot).toHaveBeenCalledTimes(1);
  expect(api.deleteAgent).not.toHaveBeenCalled();
  finishMove({ agent: { ...agent, id: 2, is_main: true } });
  await screen.findByText('Category saved.');
  fireEvent.click(save);
  expect(select.disabled).toBe(true);
  fireEvent.change(select, { target: { value: 'ungrouped' } });
  expect(api.moveBot).toHaveBeenCalledTimes(1);
  finishSave({ agent: { ...agent, id: 2 } });
  await screen.findByRole('navigation', { name: 'Bots' });
});

it('offers category changes in the inline editor but not the creation form', async () => {
  const view = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit bot' }));
  const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Category' });
  await waitFor(() => expect(select.disabled).toBe(false));
  expect(select.value).toBe('main');
  expect(screen.getByText('Category changes save immediately.')).toBeTruthy();
  view.unmount();
  mount('/agents/new');
  await screen.findByRole('textbox', { name: 'Name' });
  expect(screen.queryByRole('combobox', { name: 'Category' })).toBeNull();
});

it('keeps an empty main category available for drops without a visible heading', async () => {
  vi.mocked(api.agents).mockResolvedValue({ agents: [{ ...agent, is_main: false }] });
  vi.spyOn(api, 'moveBot').mockResolvedValue({ agent });
  mount();
  await screen.findByRole('link', { name: 'Support Agent' });
  const main = screen.getByRole('region', { name: 'Main Bots' });

  expect(main.textContent).toBe('');
  expect(main.firstElementChild?.className).toBe('min-h-12');
  fireEvent.drop(main, { dataTransfer: { getData: () => '1' } });
  await waitFor(() => expect(api.moveBot).toHaveBeenCalledWith(1, null, true));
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
