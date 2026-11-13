// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { Workspace } from '../../../src/ui/screens/workspace.tsx';
import { markup, renderUi } from '../../support/ui/render.tsx';
import { seedSession } from '../../support/ui/socket.ts';

it('renders the populated production workspace after catalog and conversation data load', async () => {
  seedSession();
  const { container } = renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  await screen.findByRole('heading', { name: 'Berlin weekend', level: 2 });
  fireEvent.click(await screen.findByText('Webhooks', { selector: 'summary' }));
  await screen.findByRole('article', { name: 'Travel alerts' });
  await waitFor(() => {
    if (!container.querySelector('#select-agent-1[aria-current="page"]'))
      throw new Error('Bot selection is not ready');
  });
  expect(markup(container)).toMatchSnapshot();
});

it('renders first-bot guidance after an empty catalog loads', async () => {
  vi.mocked(api.agents).mockResolvedValue({ agents: [] });
  const { container } = renderUi(<Workspace />);
  await screen.findByRole('heading', { name: 'Create your first bot' });
  expect(markup(container)).toMatchSnapshot();
});

it('renders catalog failure and retry without an active conversation', async () => {
  vi.mocked(api.agents).mockRejectedValue(new Error('Could not load workspace bots.'));
  const { container } = renderUi(<Workspace />);
  await screen.findByRole('button', { name: 'Retry loading bots' });
  expect(markup(container)).toMatchSnapshot();
});
