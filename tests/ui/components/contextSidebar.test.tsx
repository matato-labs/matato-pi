// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';

import { ContextSidebar } from '../../../src/ui/components/contextSidebar.tsx';
import { workspace } from '../../support/ui/fixtures.ts';
import { markup, renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders populated bot details after webhook data loads', async () => {
  const { container } = renderUi(
    <ContextSidebar state={workspace()} width={320} onResize={() => {}} />,
  );
  await screen.findByRole('article', { name: 'Travel alerts' });
  expect(markup(container)).toMatchSnapshot();
});

it('keeps bot save and delete confirmation labels visible on desktop in the compact sidebar', async () => {
  renderUi(<ContextSidebar state={workspace()} width={320} onResize={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit bot' }));
  await screen.findByRole('option', { name: 'Research' });

  const save = screen.getByRole('button', { name: 'Save bot' });
  expect(within(save).getByText('Save bot').className).not.toMatch(/(^|\s)(hidden|sr-only)(\s|$)/);
  const remove = screen.getByRole('button', { name: 'Delete' });
  expect(within(remove).getByText('Delete').className).not.toMatch(/(^|\s)(hidden|sr-only)(\s|$)/);
  fireEvent.click(remove);

  const confirm = screen.getByRole('button', { name: 'Delete bot' });
  const cancel = screen.getByRole('button', { name: 'Cancel' });
  expect
    .soft(within(confirm).getByText('Delete bot').className)
    .not.toMatch(/(^|\s)(hidden|sr-only)(\s|$)/);
  expect
    .soft(within(cancel).getByText('Cancel').className)
    .not.toMatch(/(^|\s)(hidden|sr-only)(\s|$)/);
  fireEvent.click(cancel);
  expect(screen.queryByRole('button', { name: 'Delete bot' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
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
