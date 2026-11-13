// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { WorkspaceSelector } from '../../../src/ui/components/workspaceSelector.tsx';
import { desktop } from '../../support/ui/desktop.ts';
import { markup, renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders no desktop selector in the web app', () => {
  expect(staticUi(<WorkspaceSelector />)).toMatchSnapshot();
});

it('renders local and remote machine choices', async () => {
  desktop();
  const { container } = renderUi(<WorkspaceSelector />);
  await screen.findByText('Current machine: Local.');
  expect(markup(container)).toMatchSnapshot();
});

it('renders a pending connection while retaining the loaded machine', async () => {
  desktop({ pendingId: 'office' });
  const { container } = renderUi(<WorkspaceSelector />);
  await screen.findByText('Connecting to Office server… Still using Local.');
  expect(markup(container)).toMatchSnapshot();
});

it('renders workspace discovery failure with retry', async () => {
  const bridge = desktop();
  vi.mocked(bridge.workspaces.state).mockRejectedValue(new Error('Desktop service unavailable.'));
  const { container } = renderUi(<WorkspaceSelector />);
  await screen.findByRole('alert');
  expect(markup(container)).toMatchSnapshot();
});
