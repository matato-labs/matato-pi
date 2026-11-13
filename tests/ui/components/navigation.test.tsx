// @vitest-environment jsdom
import { expect, it } from 'vitest';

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

it('renders the open session sidebar with catalog feedback', () => {
  const state = workspace();
  state.catalog.error = 'Could not refresh bots.';
  state.drawer.open = true;
  expect(staticUi(<SessionSidebar state={state} />)).toMatchSnapshot();
});
