// @vitest-environment jsdom
import { Save, Trash2 } from 'lucide-react';
import { expect, it } from 'vitest';

import { Action, ActionLink, SidebarActionsContext } from '../../../src/ui/components/actions.tsx';
import { staticUi } from '../../support/ui/render.tsx';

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
