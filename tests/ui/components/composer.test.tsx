// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { expect, it } from 'vitest';

import { AgentDialog, Composer } from '../../../src/ui/components/composer.tsx';
import type { ExtensionDialog } from '../../../src/ui/apiTypes.ts';
import { view } from '../../support/ui/fixtures.ts';
import { staticUi } from '../../support/ui/render.tsx';

const controls: Omit<ComponentProps<typeof Composer>, 'view' | 'draft'> = {
  name: 'Travel planner',
  pending: false,
  setDraft: () => {},
  send: () => {},
  stop: () => {},
  abort: () => {},
  removeQueued: async () => true,
};

it('renders an empty ready composer', () => {
  expect(staticUi(<Composer {...controls} view={view()} draft="" />)).toMatchSnapshot();
});

it('renders a working composer with draft and queued turns', () => {
  const current = view({
    status: 'working',
    queue: { steering: ['Focus on museums.'], followUp: ['Include a rainy-day plan.'] },
    queued_turns: [{ id: 'rainy-day', message: 'Include a rainy-day plan.' }],
  });
  expect(
    staticUi(<Composer {...controls} view={current} draft="Use public transport." />),
  ).toMatchSnapshot();
});

it('renders matching slash commands while a request is pending', () => {
  const current = view({
    commands: [
      {
        name: 'skill:travel',
        description: 'Plan a trip',
        source: 'skill',
        sourceInfo: { scope: 'project' },
      },
    ],
  });
  expect(
    staticUi(<Composer {...controls} pending view={current} draft="/travel" />),
  ).toMatchSnapshot();
});

it('renders an empty command match list', () => {
  expect(staticUi(<Composer {...controls} view={view()} draft="/missing" />)).toMatchSnapshot();
});

it.each<ExtensionDialog['method']>(['select', 'confirm', 'input', 'editor'])(
  'renders a %s agent dialog',
  (method) => {
    const dialog: ExtensionDialog = {
      id: 'travel-question',
      method,
      title: 'Choose a budget',
      message: 'What is your travel budget?',
      options: ['Economy', 'Standard'],
      prefill: '200 EUR',
      placeholder: 'Enter a budget',
    };
    expect(
      staticUi(<AgentDialog dialog={dialog} pending={method === 'confirm'} respond={() => {}} />),
    ).toMatchSnapshot();
  },
);
