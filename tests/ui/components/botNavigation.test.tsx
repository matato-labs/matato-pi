// @vitest-environment jsdom
import { expect, it } from 'vitest';

import { BotList } from '../../../src/ui/components/botNavigation.tsx';
import { agent, workspace } from '../../support/ui/fixtures.ts';
import { staticUi } from '../../support/ui/render.tsx';

it('renders selected, working, unread, grouped and archived bots', () => {
  const state = workspace();
  state.catalog.agents = [
    agent({ is_working: true }),
    agent({ id: 2, name: 'Research assistant', is_main: false, bot_group_id: 1, has_unread: true }),
    agent({ id: 3, name: 'Old planner', is_main: false, archived_at: '2026-01-01' }),
  ];
  expect(staticUi(<BotList state={state} />)).toMatchSnapshot();
});

it('renders empty categories', () => {
  const state = workspace({ selected: undefined, selectedId: null });
  state.catalog.agents = [];
  expect(staticUi(<BotList state={state} />)).toMatchSnapshot();
});
