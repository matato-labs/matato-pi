// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { App } from '../../../src/ui/App.tsx';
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

it('creates a bot from the workspace modal with its selected avatar and preserves failed input', async () => {
  // jsdom does not implement native dialog methods.
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  vi.mocked(api.agents).mockResolvedValue({ agents: [] });
  const save = vi.spyOn(api, 'saveAgent').mockRejectedValueOnce(new Error('Could not save bot.'));
  save.mockResolvedValueOnce({
    agent: agent({ name: 'Orbit helper', avatar_ref: 'abstract:12:teal' }),
  });
  const user = userEvent.setup();
  renderUi(<App />);
  await screen.findByRole('heading', { name: 'Create your first bot' });

  await user.click(screen.getAllByRole('link', { name: 'Create a bot' })[0]!);
  const modal = await screen.findByRole('dialog', { name: 'Create a bot' });
  expect(screen.getByRole('heading', { name: 'Create your first bot' })).toBeTruthy();
  await user.click(within(modal).getByRole('radio', { name: 'Arch' }));
  await user.click(within(modal).getByRole('radio', { name: 'Teal' }));
  await user.type(within(modal).getByRole('textbox', { name: 'Name' }), 'Orbit helper');
  await user.type(
    within(modal).getByRole('textbox', { name: 'Instructions' }),
    'Help with daily tasks.',
  );
  await user.click(within(modal).getByRole('button', { name: 'Save bot' }));
  await within(modal).findByRole('alert');
  expect((within(modal).getByRole('radio', { name: 'Arch' }) as HTMLInputElement).checked).toBe(
    true,
  );
  expect((within(modal).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe(
    'Orbit helper',
  );
  await user.click(within(modal).getByRole('button', { name: 'Save bot' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(save).toHaveBeenLastCalledWith(
    {
      name: 'Orbit helper',
      instructions: 'Help with daily tasks.',
      avatar_ref: 'abstract:12:teal',
      model: null,
      thinking_level: null,
    },
    undefined,
  );
});

it.each(['/agents/new', '/agents/1/edit'])(
  'opens creation from %s without losing the cancelled draft',
  async (route) => {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
    const user = userEvent.setup();
    renderUi(<App />, route);
    if (route.endsWith('/edit')) {
      await screen.findByRole('heading', { name: 'Edit Travel planner' });
      await user.click(screen.getByRole('link', { name: 'New bot' }));
    }
    const modal = await screen.findByRole('dialog', { name: 'Create a bot' });
    const ids = Array.from(document.querySelectorAll('[id]'), (element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.getElementById(modal.getAttribute('aria-labelledby')!)?.textContent).toBe(
      'Create a bot',
    );
    await user.type(within(modal).getByRole('textbox', { name: 'Name' }), 'Unsaved bot');
    await user.click(within(modal).getByRole('radio', { name: 'Bloom' }));
    fireEvent(modal, new Event('cancel', { bubbles: false, cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getAllByRole('link', { name: /^(Create a bot|New bot)$/ })[0]!);
    const reopened = await screen.findByRole('dialog', { name: 'Create a bot' });
    expect(
      (within(reopened).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value,
    ).toBe('Unsaved bot');
    expect(
      (within(reopened).getByRole('radio', { name: 'Bloom' }) as HTMLInputElement).checked,
    ).toBe(true);
    await user.click(within(reopened).getByRole('button', { name: /^Cancel$/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
);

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
