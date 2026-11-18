// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { Workspace } from '../../../src/ui/screens/workspace.tsx';
import { markup, renderUi } from '../../support/ui/render.tsx';
import { seedSession } from '../../support/ui/socket.ts';

it('renders the populated production workspace after catalog and conversation data load', async () => {
  seedSession();
  const { container } = renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  await screen.findByRole('heading', { name: 'Berlin weekend', level: 2 });
  await screen.findByRole('article', { name: 'Travel alerts' });
  await waitFor(() => {
    if (!container.querySelector('#select-agent-1[aria-current="page"]'))
      throw new Error('Bot selection is not ready');
  });
  expect(markup(container)).toMatchSnapshot();

  const user = userEvent.setup();
  const details = screen.getByRole('button', { name: 'Bot details and automations' });
  expect(details.getAttribute('aria-expanded')).toBe('true');
  await user.click(details);
  expect(details.getAttribute('aria-expanded')).toBe('false');
  expect(screen.getByRole('complementary', { name: 'Bot details' }).getAttribute('data-open')).toBe(
    'false',
  );
  await user.click(details);
  expect(details.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('complementary', { name: 'Bot details' }).getAttribute('data-open')).toBe(
    'true',
  );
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
