// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react';
import { Save, Trash2 } from 'lucide-react';
import { expect, it } from 'vitest';

import { Action, ActionLink, SidebarActionsContext } from '../../../src/ui/components/actions.tsx';
import { renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders a primary action and a busy destructive action', () => {
  expect(
    staticUi(
      <>
        <Action label="Save" icon={Save} appearance="primary" />
        <Action label="Delete" icon={Trash2} appearance="danger" aria-busy />
      </>,
    ),
  ).toMatchSnapshot();
});

it('keeps compact button and link labels accessible without hover or focus tooltips', () => {
  renderUi(
    <SidebarActionsContext value={true}>
      <Action label="Save" icon={Save} />
      <ActionLink label="Settings" icon={Save} to="/settings" />
    </SidebarActionsContext>,
  );
  for (const action of [
    screen.getByRole('button', { name: 'Save' }),
    screen.getByRole('link', { name: 'Settings' }),
  ]) {
    fireEvent.mouseEnter(action);
    fireEvent.focus(action);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(action.getAttribute('title')).toBeNull();
    fireEvent.mouseLeave(action);
    fireEvent.blur(action);
  }
});

it('renders compact sidebar actions and a disabled navigation link', () => {
  expect(
    staticUi(
      <SidebarActionsContext value={true}>
        <Action label="Save" icon={Save} />
        <ActionLink label="Settings" icon={Save} to="/settings" aria-disabled />
      </SidebarActionsContext>,
    ),
  ).toMatchSnapshot();
});
