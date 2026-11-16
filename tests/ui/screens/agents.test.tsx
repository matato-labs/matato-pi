// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { AgentForm, AgentsScreen } from '../../../src/ui/screens/agents.tsx';
import { agent, models } from '../../support/ui/fixtures.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';

it('renders the populated route-selected bot editor', async () => {
  const { container } = renderUi(<AgentsScreen />, '/agents/1/edit', '/agents/:id/edit');
  await screen.findByRole('heading', { name: 'Edit Travel planner' });
  await screen.findByRole('option', { name: 'Research' });
  await screen.findByRole('option', { name: 'Claude Sonnet (anthropic)' });
  const instructions = screen.getByRole('textbox', { name: 'Instructions' });
  const category = screen.getByRole('combobox', { name: 'Category' });
  expect(
    instructions.compareDocumentPosition(category) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(markup(container)).toMatchSnapshot();
});

it('renders the new bot screen after the empty catalog loads', async () => {
  vi.mocked(api.agents).mockResolvedValue({ agents: [] });
  const { container } = renderUi(<AgentsScreen />, '/agents/new');
  await screen.findByRole('heading', { name: 'Create a bot' });
  await screen.findByRole('option', { name: 'Claude Sonnet (anthropic)' });
  expect(markup(container)).toMatchSnapshot();
});

it('renders bot catalog failure and retry', async () => {
  vi.mocked(api.agents).mockRejectedValue(new Error('Could not load bots.'));
  const { container } = renderUi(<AgentsScreen />);
  await screen.findByRole('alert');
  expect(markup(container)).toMatchSnapshot();
});

it('renders the archived inline AgentForm with unavailable model feedback', async () => {
  const { container } = renderUi(
    <AgentForm
      profile={agent({
        archived_at: '2026-01-01',
        model: 'retired/model',
        bot_group_id: 1,
        is_main: false,
      })}
      models={models}
      modelsError="Could not refresh models."
      reload={() => {}}
      inline
    />,
  );
  await screen.findByRole('option', { name: 'Research' });
  await waitFor(() => {
    if (screen.queryByText('Loading categories…')) throw new Error('Categories are still loading');
  });
  expect(markup(container)).toMatchSnapshot();
});
