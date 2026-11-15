// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { ConnectionsSettings } from '../../../src/ui/screens/connectionsSettings.tsx';
import { desktop } from '../../support/ui/desktop.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';

it('renders saved desktop connections and the ready add form', async () => {
  desktop();
  const { container } = renderUi(<ConnectionsSettings />);
  await screen.findByText('Office server');
  await screen.findByRole('button', { name: 'Save connection' });
  expect(markup(container)).toMatchSnapshot();
});

it('renders empty desktop connections', async () => {
  const bridge = desktop();
  vi.mocked(bridge.connections.list).mockResolvedValue({ activeId: 'local', remotes: [] });
  const { container } = renderUi(<ConnectionsSettings />);
  await screen.findByText('No remote connections saved.');
  await screen.findByRole('button', { name: 'Save connection' });
  expect(markup(container)).toMatchSnapshot();
});

it('renders remote workspace guidance instead of local connection controls', async () => {
  desktop({ loadedId: 'office', local: false });
  const { container } = renderUi(<ConnectionsSettings />);
  await screen.findByText(/Switch to Local to edit desktop connections/);
  expect(markup(container)).toMatchSnapshot();
});

it('renders saved connection load failure and retry', async () => {
  const bridge = desktop();
  vi.mocked(bridge.connections.list).mockRejectedValue(
    new Error('Could not load saved connections.'),
  );
  const { container } = renderUi(<ConnectionsSettings />);
  await screen.findByRole('alert');
  await screen.findByRole('button', { name: 'Save connection' });
  expect(markup(container)).toMatchSnapshot();
});
