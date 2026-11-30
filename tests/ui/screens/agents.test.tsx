// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { api } from '../../../src/ui/api.ts';
import { App } from '../../../src/ui/App.tsx';
import { AgentForm, AgentsScreen } from '../../../src/ui/screens/agents.tsx';
import { agent, models } from '../../support/ui/fixtures.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';
import { seedSession } from '../../support/ui/socket.ts';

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
  seedSession();
  const save = vi.spyOn(api, 'saveAgent').mockRejectedValueOnce(new Error('Could not save bot.'));
  save.mockResolvedValueOnce({
    agent: agent({ id: 42, name: 'Orbit helper', avatar_ref: 'image:9:teal' }),
  });
  const user = userEvent.setup();
  renderUi(<App />);
  await screen.findByRole('heading', { name: 'Create your first bot' });

  await user.click(
    within(screen.getByRole('complementary', { name: 'Sessions' })).getByRole('link', {
      name: 'Create a bot',
    }),
  );
  const modal = await screen.findByRole('dialog', { name: 'Create a bot' });
  expect(screen.getByRole('heading', { name: 'Create your first bot' })).toBeTruthy();
  expect(
    within(within(modal).getByRole('group', { name: 'Avatar · Fluffy bird' })).getAllByRole(
      'radio',
    ),
  ).toHaveLength(10);
  await user.click(within(modal).getByRole('radio', { name: 'Wizard bird' }));
  await user.click(within(modal).getByRole('radio', { name: 'Teal' }));
  await user.type(within(modal).getByRole('textbox', { name: 'Name' }), 'Orbit helper');
  await user.type(within(modal).getByRole('textbox', { name: 'Role' }), 'Tech Lead');
  await user.type(
    within(modal).getByRole('textbox', { name: 'Instructions' }),
    'Help with daily tasks.',
  );
  await user.click(within(modal).getByRole('button', { name: 'Save bot' }));
  await within(modal).findByRole('alert');
  expect((within(modal).getByRole('radio', { name: 'Teal' }) as HTMLInputElement).checked).toBe(
    true,
  );
  expect(
    (within(modal).getByRole('radio', { name: 'Wizard bird' }) as HTMLInputElement).checked,
  ).toBe(true);
  expect((within(modal).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe(
    'Orbit helper',
  );
  await user.click(within(modal).getByRole('button', { name: 'Save bot' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await screen.findByRole('heading', { name: 'Berlin weekend', level: 2 });
  expect(api.createSession).toHaveBeenLastCalledWith(42);
  expect(save).toHaveBeenLastCalledWith(
    {
      name: 'Orbit helper',
      role: 'Tech Lead',
      instructions: 'Help with daily tasks.',
      avatar_ref: 'image:9:teal',
      model: null,
      thinking_level: null,
    },
    undefined,
  );
});

it.each(['/', '/agents/new', '/agents/1/edit'])(
  'opens creation from %s without losing the cancelled draft',
  async (route) => {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
    // jsdom does not blur focused descendants when their background becomes inert.
    const setAttribute = HTMLElement.prototype.setAttribute;
    vi.spyOn(HTMLElement.prototype, 'setAttribute').mockImplementation(function (
      this: HTMLElement,
      name,
      value,
    ) {
      setAttribute.call(this, name, value);
      if (name === 'inert' && this.contains(document.activeElement))
        (document.activeElement as HTMLElement).blur();
    });
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
      this: HTMLElement,
      options,
    ) {
      if (!this.closest('[inert]')) focus.call(this, options);
    });
    if (route === '/') vi.mocked(api.agents).mockResolvedValue({ agents: [] });
    const user = userEvent.setup();
    renderUi(<App />, route);
    let opener: HTMLElement | undefined;
    if (route !== '/agents/new') {
      await screen.findByRole('heading', {
        name: route === '/' ? 'Create your first bot' : 'Edit Travel planner',
      });
      opener = screen
        .getAllByRole('link', {
          name: route === '/' ? 'Create a bot' : 'New bot',
        })
        .at(-1)!;
      opener.focus();
      await user.keyboard('{Enter}');
    }
    const modal = await screen.findByRole('dialog', { name: 'Create a bot' });
    const ids = Array.from(document.querySelectorAll('[id]'), (element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.getElementById(modal.getAttribute('aria-labelledby')!)?.textContent).toBe(
      'Create a bot',
    );
    await user.type(within(modal).getByRole('textbox', { name: 'Name' }), 'Unsaved bot');
    await user.click(within(modal).getByRole('radio', { name: 'Horned monster' }));
    await user.click(within(modal).getByRole('radio', { name: 'Blue' }));
    fireEvent(modal, new Event('cancel', { bubbles: false, cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    if (opener) await waitFor(() => expect(document.activeElement).toBe(opener));
    opener = screen.getAllByRole('link', { name: /^(Create a bot|New bot)$/ })[0]!;
    opener.focus();
    await user.keyboard('{Enter}');
    const reopened = await screen.findByRole('dialog', { name: 'Create a bot' });
    expect(
      (within(reopened).getByRole('radio', { name: 'Blue' }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (within(reopened).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value,
    ).toBe('Unsaved bot');
    expect(
      (within(reopened).getByRole('radio', { name: 'Horned monster' }) as HTMLInputElement).checked,
    ).toBe(true);
    await user.click(within(reopened).getByRole('button', { name: /^Cancel$/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    await user.keyboard('{Enter}');
    const closing = await screen.findByRole('dialog', { name: 'Create a bot' });
    await user.click(within(closing).getByRole('button', { name: 'Close bot creation' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  },
);

it('keeps background details open when Escape cannot dismiss a pending bot save', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  vi.mocked(api.agents).mockResolvedValue({ agents: [] });
  let rejectSave!: (error: Error) => void;
  vi.spyOn(api, 'saveAgent').mockImplementation(
    () => new Promise((_resolve, reject) => (rejectSave = reject)),
  );
  const user = userEvent.setup();
  renderUi(<App />);
  await screen.findByRole('heading', { name: 'Create your first bot' });
  const details = screen.getByRole('button', { name: 'Bot details and automations' });
  expect(details.getAttribute('aria-expanded')).toBe('true');
  await user.click(screen.getAllByRole('link', { name: 'Create a bot' })[0]!);
  const modal = await screen.findByRole('dialog', { name: 'Create a bot' });
  await user.type(within(modal).getByRole('textbox', { name: 'Name' }), 'Pending bot');
  await user.click(within(modal).getByRole('button', { name: 'Save bot' }));
  await within(modal).findByText('Saving changes…');

  // Brave moves focus to BODY when Save disables the focused fieldset.
  document.body.setAttribute('tabindex', '-1');
  document.body.focus();
  document.body.removeAttribute('tabindex');
  expect(document.activeElement).toBe(document.body);
  fireEvent.keyDown(document.body, { key: 'Escape' });
  fireEvent(modal, new Event('cancel', { cancelable: true }));
  await user.click(within(modal).getByRole('button', { name: 'Close bot creation' }));
  expect(screen.getByRole('dialog')).toBe(modal);
  expect(details.getAttribute('aria-expanded')).toBe('true');

  rejectSave(new Error('Synthetic save failure'));
  await within(modal).findByRole('alert');
  await user.click(within(modal).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(details.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(details.getAttribute('aria-expanded')).toBe('false');
});

it('keeps creation open when the workspace catalog arrives, then resumes the conversation on cancel', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  let loadCatalog!: (result: { agents: Array<ReturnType<typeof agent>> }) => void;
  vi.mocked(api.agents).mockImplementation(() => new Promise((resolve) => (loadCatalog = resolve)));
  seedSession();
  const user = userEvent.setup();
  renderUi(<App />);
  await screen.findByText('Loading bots…');
  await user.click(screen.getByRole('link', { name: 'Create a bot' }));
  const modal = await screen.findByRole('dialog', { name: 'Create a bot' });
  await user.type(within(modal).getByRole('textbox', { name: 'Name' }), 'Keep this draft');

  await act(async () => loadCatalog({ agents: [agent()] }));

  expect(screen.getByRole('dialog', { name: 'Create a bot' })).toBe(modal);
  expect((within(modal).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe(
    'Keep this draft',
  );
  await user.click(within(modal).getByRole('button', { name: 'Cancel' }));
  await screen.findByRole('heading', { name: 'Berlin weekend', level: 2 });
  expect(screen.queryByRole('dialog')).toBeNull();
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
        avatar_ref: 'image:12',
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
  expect((screen.getByRole('radio', { name: 'Horned monster' }) as HTMLInputElement).checked).toBe(
    true,
  );
  await waitFor(() => {
    if (screen.queryByText('Loading categories…')) throw new Error('Categories are still loading');
  });
  expect(markup(container)).toMatchSnapshot();
});

it.each(['closed', 'callback', 'reopened', 'edited'])(
  'keeps the workspace and draft when a dismissed bot save completes: %s',
  async (scenario) => {
    const { act } = await import('@testing-library/react');
    const { Link, Route, Routes, useLocation, useNavigate } = await import('react-router-dom');
    const saved = vi.fn();
    let acknowledge!: (result: { agent: ReturnType<typeof agent> }) => void;
    vi.spyOn(api, 'saveAgent').mockImplementation(
      () => new Promise((resolve) => (acknowledge = resolve)),
    );
    const key = `pi-form-draft:${JSON.stringify([location.origin, 'web', 'bot:new'])}`;
    const reopened = scenario === 'reopened' || scenario === 'edited';
    const expectedName = scenario === 'edited' ? 'Newer bot draft' : 'Committed bot';

    function Workspace() {
      const navigate = useNavigate();
      const location = useLocation();
      return (
        <>
          <output aria-label="Current route">{location.pathname}</output>
          <button onClick={() => navigate(-1)}>Browser Back</button>
          <Routes>
            <Route
              path="/workspace"
              element={
                <>
                  <input aria-label="Message" defaultValue="Keep this workspace draft" />
                  <Link to="/agents/new">Create a bot</Link>
                </>
              }
            />
            <Route
              path="/agents/new"
              element={
                <AgentForm
                  models={models}
                  modelsError=""
                  reload={() => {}}
                  onSaved={scenario === 'callback' ? saved : undefined}
                />
              }
            />
          </Routes>
        </>
      );
    }

    const user = userEvent.setup();
    renderUi(<Workspace />, '/workspace');
    await user.click(screen.getByRole('link', { name: 'Create a bot' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Committed bot');
    await user.click(screen.getByRole('button', { name: 'Save bot' }));
    await screen.findByText('Saving changes…');
    await user.click(screen.getByRole('button', { name: 'Browser Back' }));
    expect(JSON.parse(localStorage.getItem(key)!).name).toBe('Committed bot');
    if (reopened) await user.click(screen.getByRole('link', { name: 'Create a bot' }));
    if (scenario === 'edited') {
      await user.clear(screen.getByRole('textbox', { name: 'Name' }));
      await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Newer bot draft');
      await waitFor(() =>
        expect(JSON.parse(localStorage.getItem(key)!).name).toBe('Newer bot draft'),
      );
    }

    await act(async () => acknowledge({ agent: agent({ id: 42, name: 'Committed bot' }) }));

    expect(screen.getByLabelText('Current route').textContent).toBe(
      reopened ? '/agents/new' : '/workspace',
    );
    expect(saved).not.toHaveBeenCalled();
    if (scenario === 'edited')
      expect(JSON.parse(localStorage.getItem(key)!).name).toBe('Newer bot draft');
    else expect(localStorage.getItem(key)).toBeNull();
    if (!reopened) {
      expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLInputElement).value).toBe(
        'Keep this workspace draft',
      );
      return;
    }
    const name = screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
    expect(name.value).toBe(expectedName);
    await user.type(name, ' continued');
    await user.click(screen.getByRole('button', { name: 'Browser Back' }));
    await user.click(screen.getByRole('link', { name: 'Create a bot' }));
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe(
      `${expectedName} continued`,
    );
  },
);
