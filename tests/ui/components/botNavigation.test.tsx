// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import { BotList } from '../../../src/ui/components/botNavigation.tsx';
import { agent, workspace } from '../../support/ui/fixtures.ts';
import { renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders selected, working, unread, grouped and archived bots and collapses name-only categories', async () => {
  const state = workspace();
  state.catalog.agents = [
    agent({ role: 'Chief Technology Officer', is_working: true }),
    agent({ id: 2, name: 'Research assistant', is_main: false, bot_group_id: 1, has_unread: true }),
    agent({ id: 3, name: 'Old planner', is_main: false, archived_at: '2026-01-01' }),
  ];
  expect(staticUi(<BotList state={state} />)).toMatchSnapshot();
  renderUi(<BotList state={state} />);
  const user = userEvent.setup();
  const category = screen.getByRole('button', { name: 'Research' });
  expect(category.textContent).toBe('Research');
  expect(category.getAttribute('aria-expanded')).toBe('true');
  expect(within(category).queryByText(/1/)).toBeNull();
  expect(screen.getByRole('link', { name: 'Research assistant — New answer' })).toBeTruthy();
  await user.click(category);
  expect(category.getAttribute('aria-expanded')).toBe('false');
  expect(document.getElementById(category.getAttribute('aria-controls')!)?.hidden).toBe(true);
  expect(screen.queryByRole('link', { name: 'Research assistant — New answer' })).toBeNull();
  expect(
    screen.getByRole('link', { name: 'Travel planner — Chief Technology Officer — Working' }),
  ).toBeTruthy();
  await user.keyboard('{Enter}');
  expect(category.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('link', { name: 'Research assistant — New answer' })).toBeTruthy();
});

it('renders empty categories', () => {
  const state = workspace({ selected: undefined, selectedId: null });
  state.catalog.agents = [];
  expect(staticUi(<BotList state={state} />)).toMatchSnapshot();
  renderUi(<BotList state={state} />);
  const main = screen.getByRole('region', { name: 'Main Bots' });
  expect(main.classList.contains('mb-3.5')).toBe(false);
  expect(main.querySelector('#bot-group-main')?.classList.contains('min-h-12')).toBe(false);
  expect(main.textContent).toBe('');
});
