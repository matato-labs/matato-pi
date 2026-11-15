// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import { ContextSidebar } from '../../../src/ui/components/contextSidebar.tsx';
import { workspace } from '../../support/ui/fixtures.ts';
import { markup, renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders populated bot details after webhook data loads', async () => {
  const { container } = renderUi(
    <ContextSidebar state={workspace()} width={320} onResize={() => {}} />,
  );
  fireEvent.click(screen.getByText('Webhooks', { selector: 'summary' }));
  await screen.findByRole('article', { name: 'Travel alerts' });
  expect(markup(container)).toMatchSnapshot();
});

it('renders empty bot details', () => {
  expect(
    staticUi(
      <ContextSidebar
        state={workspace({ selected: undefined, selectedId: null })}
        width={320}
        onResize={() => {}}
      />,
    ),
  ).toMatchSnapshot();
});

it('renders catalog failure and retry in bot details', () => {
  const state = workspace({ selected: undefined, selectedId: null });
  state.catalog.error = 'Could not load bot details.';
  expect(
    staticUi(<ContextSidebar state={state} width={320} onResize={() => {}} />),
  ).toMatchSnapshot();
});
