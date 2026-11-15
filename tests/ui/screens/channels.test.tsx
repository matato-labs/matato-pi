// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { ChannelsScreen } from '../../../src/ui/screens/channels.tsx';
import { configuration, connection } from '../../support/ui/fixtures.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';

it('renders a connected Telegram integration after API data loads', async () => {
  const { container } = renderUi(<ChannelsScreen />);
  await screen.findByLabelText('Allow list');
  await screen.findByText(/Native credential service is reachable/);
  expect(markup(container)).toMatchSnapshot();
});

it('renders unconfigured Discord setup and unavailable credential storage', async () => {
  vi.mocked(api.connections).mockResolvedValue({ connections: [] });
  vi.mocked(api.settings).mockResolvedValue({ configuration, secrets_configured: false });
  const { container } = renderUi(<ChannelsScreen />, '/settings/channels?integration=discord');
  await screen.findByLabelText('Allow list');
  await screen.findByText(/Secret storage is unavailable/);
  expect(markup(container)).toMatchSnapshot();
});

it('renders a failed integration with its saved allow list', async () => {
  vi.mocked(api.connections).mockResolvedValue({
    connections: [connection({ state: 'failed', last_error: 'Token rejected by Telegram.' })],
  });
  const { container } = renderUi(<ChannelsScreen />);
  await screen.findByLabelText('Allow list');
  await screen.findByText('Token rejected by Telegram.');
  expect(markup(container)).toMatchSnapshot();
});

it('renders status request failure and retry', async () => {
  vi.mocked(api.connections).mockRejectedValue(new Error('Could not refresh connections.'));
  const { container } = renderUi(<ChannelsScreen />);
  await screen.findByRole('alert');
  await screen.findByText(/Native credential service is reachable/);
  expect(markup(container)).toMatchSnapshot();
});
