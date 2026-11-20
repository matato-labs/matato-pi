// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { App } from '../../../src/ui/App.tsx';
import { api } from '../../../src/ui/api.ts';
import { Workspace } from '../../../src/ui/screens/workspace.tsx';
import { agent, session, snapshot, timestamp, view } from '../../support/ui/fixtures.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';
import { seedSession } from '../../support/ui/socket.ts';

it('renders the populated production workspace after catalog and conversation data load', async () => {
  vi.stubGlobal('innerWidth', 1024);
  vi.stubGlobal('innerHeight', 844);
  vi.stubGlobal(
    'visualViewport',
    Object.assign(new EventTarget(), { height: 420, scale: 1, offsetTop: 0 }),
  );
  seedSession();
  const { container } = renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  await screen.findByRole('heading', { name: 'Berlin weekend', level: 2 });
  await screen.findByRole('article', { name: 'Travel alerts' });
  await waitFor(() => {
    if (!container.querySelector('#select-agent-1[aria-current="page"]'))
      throw new Error('Bot selection is not ready');
  });
  expect((container.firstElementChild as HTMLDivElement).style.position).toBe('');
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

it('switches chats by keyboard and sends a selected mention in the new chat', async () => {
  const bots = [
    agent({ name: 'Matato' }),
    agent({ id: 2, name: 'Matis Research' }),
    agent({ id: 3, name: 'Matis Support' }),
    agent({ id: 4, name: 'Matis Archive', archived_at: timestamp }),
  ];
  const target = session({ id: 'matis-support', agent_id: 3, name: 'Matis Support' });
  vi.mocked(api.agents).mockResolvedValue({ agents: bots });
  vi.mocked(api.createSession).mockResolvedValue({ session: target });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  seedSession({
    type: 'snapshot',
    ...snapshot({
      metadata: target,
      view: view({ commands: [{ name: 'skill:travel' }] }),
    }),
  });
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  renderUi(<App />, '/missing');
  const user = userEvent.setup();
  const back = screen.getByRole('link', { name: 'Return to conversations' });
  back.focus();

  await user.keyboard('{Meta>}k{/Meta}');
  let dialog = screen.getByRole('dialog', { name: 'Switch bot' });
  let search = within(dialog).getByRole('combobox', { name: 'Find a bot' });
  expect(document.activeElement).toBe(search);
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  expect(document.activeElement).toBe(back);

  await user.keyboard('{Meta>}k{/Meta}');
  dialog = screen.getByRole('dialog', { name: 'Switch bot' });
  search = within(dialog).getByRole('combobox', { name: 'Find a bot' });
  await within(dialog).findByRole('option', { name: 'Matato' });
  await user.type(search, 'not a bot');
  await within(dialog).findByText('No bots match.');
  expect(markup(dialog)).toMatchSnapshot('bot switcher with no matches');

  await user.clear(search);
  await user.type(search, 'mati');
  expect(within(dialog).queryByRole('option', { name: 'Matato' })).toBeNull();
  await user.keyboard('{ArrowDown}');
  expect(markup(dialog)).toMatchSnapshot('filtered bot switcher with a keyboard selection');
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('heading', { name: 'Matis Support', level: 1 })).toBeTruthy();
  expect(screen.queryByRole('dialog', { name: 'Switch bot' })).toBeNull();

  const message = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  await user.type(message, 'Email contact@example.com');
  expect(screen.queryByRole('listbox', { name: 'Bot mentions' })).toBeNull();
  await user.clear(message);
  await user.type(message, '/travel');
  expect(screen.getByRole('option', { name: /skill:travel/ })).toBeTruthy();
  await user.keyboard('{Escape}');
  await user.clear(message);
  await user.type(message, 'Ask @mat');
  const mentions = screen.getByRole('listbox', { name: 'Bot mentions' });
  expect(
    within(mentions)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual(['Matato', 'Matis Research']);
  await user.keyboard('{ArrowDown}');
  expect(markup(mentions)).toMatchSnapshot('inline bot mention picker with a keyboard selection');
  await user.keyboard('{Enter}');
  expect(message.value).toBe('Ask @"Matis Research" ');
  expect(request).not.toHaveBeenCalled();
  await user.type(message, 'for opening hours.{Enter}');
  await waitFor(() => {
    expect(request).toHaveBeenCalledWith(
      '/api/ui/sessions/matis-support/command',
      expect.objectContaining({
        body: JSON.stringify({
          type: 'prompt',
          message: 'Ask @"Matis Research" for opening hours.',
        }),
      }),
    );
  });
});

it('keeps bot mentions reachable while the mobile keyboard shrinks the visible viewport', async () => {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('innerHeight', 844);
  const viewport = Object.assign(new EventTarget(), { height: 844, scale: 1, offsetTop: 0 });
  vi.stubGlobal('visualViewport', viewport);
  vi.mocked(api.agents).mockResolvedValue({
    agents: [agent(), agent({ id: 2, name: 'Research' })],
  });
  seedSession();
  const { container } = renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  const workspace = container.firstElementChild as HTMLDivElement;
  const message = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  const user = userEvent.setup();
  await user.click(message);

  viewport.height = 420;
  viewport.dispatchEvent(new Event('resize'));
  expect(workspace.style.getPropertyValue('--workspace-height')).toBe('420px');

  viewport.offsetTop = 40;
  viewport.dispatchEvent(new Event('scroll'));
  await user.type(message, 'Ask @res');

  expect(workspace.style.position).toBe('fixed');
  expect(workspace.style.inset).toBe('40px 0 auto');
  expect(workspace.style.height).toBe('var(--workspace-height)');
  const mentions = screen.getByRole('listbox', { name: 'Bot mentions' });
  await user.click(within(mentions).getByRole('option', { name: 'Research' }));
  expect(message.value).toBe('Ask @Research ');
  expect(document.activeElement).toBe(message);
  expect(screen.queryByRole('listbox', { name: 'Bot mentions' })).toBeNull();
  await user.keyboard('@res');
  expect(screen.getByRole('option', { name: 'Research' })).toBeTruthy();

  vi.stubGlobal('innerWidth', 900);
  fireEvent(window, new Event('resize'));
  expect(workspace.style.position).toBe('');
  expect(workspace.style.getPropertyValue('--workspace-height')).toBe('');
  viewport.dispatchEvent(new Event('resize'));
  viewport.dispatchEvent(new Event('scroll'));
  expect(workspace.style.position).toBe('');

  vi.stubGlobal('innerWidth', 390);
  fireEvent(window, new Event('resize'));
  expect(workspace.style.inset).toBe('40px 0 auto');

  await user.click(screen.getByRole('heading', { name: 'Berlin weekend', level: 2 }));
  viewport.height = 844;
  viewport.offsetTop = 0;
  viewport.dispatchEvent(new Event('resize'));
  expect(workspace.style.position).toBe('');
  expect(workspace.style.inset).toBe('');
  expect(workspace.style.height).toBe('');
  expect(workspace.style.getPropertyValue('--workspace-height')).toBe('');
  expect(message.value).toBe('Ask @Research @res');
  expect(screen.getByRole('option', { name: 'Research' })).toBeTruthy();

  viewport.height = 420;
  viewport.dispatchEvent(new Event('resize'));
  expect(workspace.style.position).toBe('fixed');

  viewport.scale = 2;
  viewport.dispatchEvent(new Event('resize'));
  expect(workspace.style.position).toBe('');
  expect(workspace.style.getPropertyValue('--workspace-height')).toBe('');
});

it('offers bot mentions on narrow screens without VisualViewport', async () => {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('visualViewport', undefined);
  vi.mocked(api.agents).mockResolvedValue({
    agents: [agent(), agent({ id: 2, name: 'Research' })],
  });
  seedSession();
  const { container } = renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  const message = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  const user = userEvent.setup();

  await user.type(message, '@res');
  await user.click(await screen.findByRole('option', { name: 'Research' }));
  expect(message.value).toBe('@Research ');
  expect((container.firstElementChild as HTMLDivElement).style.position).toBe('');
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
