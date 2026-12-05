import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import { ConnectionsSettings } from '../../../src/ui/screens/connectionsSettings.tsx';
import { desktop } from '../../support/ui/desktop.ts';
import { renderUi } from '../../support/ui/render.tsx';

it('opens device-owned settings from a remote workspace without exposing a server address form', async () => {
  const bridge = desktop({ loadedId: 'office', local: false });
  renderUi(<ConnectionsSettings />);
  await userEvent.click(screen.getByRole('button', { name: 'Open connection setup' }));

  expect(bridge.workspaces.openSetup).toHaveBeenCalledOnce();
  expect(screen.queryByRole('textbox')).toBeNull();
});
