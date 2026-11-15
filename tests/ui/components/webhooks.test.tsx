// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { Webhooks } from '../../../src/ui/components/webhooks.tsx';
import { webhook } from '../../support/ui/fixtures.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';

it('renders seeded webhook endpoints and controls', async () => {
  const { container } = renderUi(<Webhooks agentId={1} archived={false} />);
  fireEvent.click(screen.getByText('Webhooks', { selector: 'summary' }));
  await screen.findByRole('article', { name: 'Travel alerts' });
  expect(markup(container)).toMatchSnapshot();
});

it('renders disabled webhooks for an archived bot', async () => {
  vi.mocked(api.webhooks).mockResolvedValue({ webhooks: [webhook({ enabled: false })] });
  const { container } = renderUi(<Webhooks agentId={1} archived />);
  fireEvent.click(screen.getByText('Webhooks', { selector: 'summary' }));
  await screen.findByRole('article', { name: 'Travel alerts' });
  expect(markup(container)).toMatchSnapshot();
});

it('renders the empty webhook guidance', async () => {
  vi.mocked(api.webhooks).mockResolvedValue({ webhooks: [] });
  const { container } = renderUi(<Webhooks agentId={1} archived={false} />);
  fireEvent.click(screen.getByText('Webhooks', { selector: 'summary' }));
  await screen.findByText(/No webhooks/);
  expect(markup(container)).toMatchSnapshot();
});

it('renders API failure and retry', async () => {
  vi.mocked(api.webhooks).mockRejectedValue(new Error('Could not load webhooks.'));
  const { container } = renderUi(<Webhooks agentId={1} archived={false} />);
  fireEvent.click(screen.getByText('Webhooks', { selector: 'summary' }));
  await screen.findByRole('alert');
  expect(markup(container)).toMatchSnapshot();
});
