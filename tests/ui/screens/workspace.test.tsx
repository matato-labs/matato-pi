// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { Link } from 'react-router-dom';

import type { BrowserState } from '../../../src/shared/browser.ts';
import { browserApi } from '../../../src/ui/browserApi.ts';
import { browserFrame, browserState, controlBrowser, loadBrowserImage } from '../browserFixture.ts';

import { App } from '../../../src/ui/App.tsx';
import { api } from '../../../src/ui/api.ts';
import { Workspace } from '../../../src/ui/screens/workspace.tsx';
import { agent, session, snapshot, timestamp, view } from '../../support/ui/fixtures.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';
import { seedSession } from '../../support/ui/socket.ts';

it('keeps the desktop user browser separate from bot details', async () => {
  vi.stubGlobal('desktop', { workspaces: { state: async () => null } });
  seedSession();
  renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  await screen.findByRole('heading', { name: 'Berlin weekend', level: 2 });

  const user = userEvent.setup();
  const toggle = screen.getByRole('button', { name: 'Browser sidebar' });
  await user.click(toggle);
  const browser = screen.getByRole('complementary', { name: 'Browser sidebar' });
  expect(within(browser).getAllByRole('button')).toEqual([
    within(browser).getByRole('button', { name: 'Browser' }),
  ]);

  await user.click(within(browser).getByRole('button', { name: 'Browser' }));
  await user.click(within(browser).getByRole('button', { name: 'New browser tab' }));
  await user.click(screen.getByRole('button', { name: 'Bot details and automations' }));
  expect(browser.hidden).toBe(true);
  await user.click(toggle);
  await user.click(within(browser).getByRole('button', { name: 'Close tab 2' }));
  expect(browser.hidden).toBe(false);
  await user.click(within(browser).getByRole('button', { name: 'Close tab 1' }));
  expect(browser.hidden).toBe(true);
  expect(document.activeElement).toBe(toggle);
});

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
  const command = '/api/ui/sessions/matis-support/command';
  expect(request).not.toHaveBeenCalledWith(command, expect.anything());
  await user.type(message, 'for opening hours.{Enter}');
  await waitFor(() => {
    expect(request).toHaveBeenCalledWith(
      command,
      expect.objectContaining({
        body: JSON.stringify({
          type: 'prompt',
          message: 'Ask @"Matis Research" for opening hours.',
        }),
      }),
    );
  });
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

it('opens the current browser once without replacing the draft, transcript, focus, or selected conversation', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  let discover: (state: BrowserState) => void = () => {};
  const metadata = new Promise<BrowserState>((resolve) => {
    discover = resolve;
  });
  const read = vi
    .spyOn(browserApi, 'state')
    .mockImplementation((id) =>
      id === 'trip' ? metadata : Promise.resolve(browserState({ sessionId: id })),
    );
  vi.spyOn(browserApi, 'admission').mockResolvedValue({
    token: 'viewer-admission',
    expiresAt: Date.now() + 30000,
  });
  seedSession();
  controlBrowser();
  const user = userEvent.setup();
  renderUi(
    <>
      <Link to="/sessions/other">Other conversation</Link>
      <Link to="/sessions/trip">Original conversation</Link>
      <Workspace />
    </>,
    '/sessions/trip',
    '/sessions/:id',
  );
  const draft = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  await user.type(draft, 'Keep my draft');
  const transcript = screen.getByRole('region', { name: 'Conversation transcript' });
  transcript.scrollTop = 87;

  await act(async () => {
    discover(browserState({ status: 'starting' }));
  });
  expect(screen.getByRole('button', { name: 'Hide browser' })).toBeTruthy();
  expect(document.activeElement).toBe(draft);
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(draft);
  expect(draft.value).toBe('Keep my draft');
  expect(screen.getByRole('region', { name: 'Conversation transcript' })).toBe(transcript);
  expect(transcript.scrollTop).toBe(87);
  expect(read.mock.calls.every(([id]) => id === 'trip')).toBe(true);

  await user.click(screen.getByRole('button', { name: 'Hide browser' }));
  act(() => vi.advanceTimersByTime(6000));
  expect(screen.getByRole('button', { name: 'Open browser' }).getAttribute('aria-expanded')).toBe(
    'false',
  );
  await user.click(screen.getByRole('link', { name: 'Other conversation' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Hide browser' })).toBeTruthy());
  expect(read.mock.calls.some(([id]) => id === 'other')).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Hide browser' }));
  await user.click(screen.getByRole('link', { name: 'Original conversation' }));
  act(() => vi.advanceTimersByTime(6000));
  expect(screen.getByRole('button', { name: 'Open browser' }).getAttribute('aria-expanded')).toBe(
    'false',
  );
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe(
    'Keep my draft',
  );
});

it('opens a chat link in the side browser and shows the requested tab', async () => {
  const state = vi
    .spyOn(browserApi, 'state')
    .mockResolvedValue(
      browserState({ status: 'not-started', browserId: null, generation: null, tabs: [] }),
    );
  const openLink = vi.spyOn(browserApi, 'openLink').mockImplementation(async () => {
    state.mockResolvedValue(browserState());
    return { targetId: 'tab-two' };
  });
  vi.spyOn(browserApi, 'admission').mockResolvedValue({
    token: 'viewer-admission',
    expiresAt: Date.now() + 30000,
  });
  seedSession({
    type: 'snapshot',
    ...snapshot({
      view: view({
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: '[Read the guide](https://fixture.example/popup)' }],
          },
        ],
      }),
    }),
  });
  const sockets = controlBrowser();
  renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  const user = userEvent.setup();
  const link = await screen.findByRole('link', { name: 'Read the guide' });
  await user.click(link);
  expect(openLink.mock.calls[0]?.slice(0, 2)).toEqual(['trip', 'https://fixture.example/popup']);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Hide browser' })).toBeTruthy());

  await waitFor(() =>
    expect(sockets[0]?.sent).toContainEqual({ type: 'admit', token: 'viewer-admission' }),
  );
  act(() => sockets[0]?.state());
  expect(sockets[0]?.sent).toContainEqual({ type: 'select', targetId: 'tab-two' });
  act(() => sockets[0]?.state(browserState(), 'tab-two'));
  expect(screen.getByLabelText<HTMLSelectElement>('Viewed browser tab').value).toBe('tab-two');
  expect(screen.getByRole('link', { name: 'Read the guide' })).toBe(link);
});

it('shows a background browser without opening a viewer or disturbing the current draft', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  const status = vi.spyOn(browserApi, 'status').mockResolvedValue({ sessions: [] });
  vi.spyOn(browserApi, 'state').mockResolvedValue(
    browserState({ status: 'not-started', browserId: null, generation: null, tabs: [] }),
  );
  const admission = vi.spyOn(browserApi, 'admission');
  seedSession();
  const user = userEvent.setup();
  renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  const draft = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  await user.type(draft, 'Keep my current draft');

  status.mockResolvedValue({ sessions: ['other'] });
  await act(async () => vi.advanceTimersByTime(2000));
  expect(screen.getByText('1 background browser active').getAttribute('role')).toBe('status');
  expect(screen.getByRole('heading', { name: 'Berlin weekend', level: 2 })).toBeTruthy();
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(draft);
  expect(draft.value).toBe('Keep my current draft');
  expect(document.activeElement).toBe(draft);
  expect(screen.getByRole('button', { name: 'Open browser' }).getAttribute('aria-expanded')).toBe(
    'false',
  );
  expect(admission).not.toHaveBeenCalled();

  status.mockResolvedValue({ sessions: ['trip'] });
  await act(async () => vi.advanceTimersByTime(2000));
  expect(screen.queryByText('1 background browser active')).toBeNull();
});

it('keeps separate Browser and Details widths and returns focus on Escape', async () => {
  vi.stubGlobal('innerWidth', 1600);
  vi.spyOn(browserApi, 'state').mockResolvedValue(
    browserState({ status: 'not-started', browserId: null, generation: null, tabs: [] }),
  );
  seedSession();
  const user = userEvent.setup();
  const { container } = renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  await screen.findByRole('textbox', { name: 'Message' });
  const details = screen.getByRole('separator', { name: 'Resize bot details' });
  fireEvent.keyDown(details, { key: 'End' });
  expect(details.getAttribute('aria-valuenow')).toBe('560');

  await user.click(screen.getByRole('button', { name: 'Open browser' }));
  const browser = screen.getByRole('separator', { name: 'Resize browser' });
  expect(Number(browser.getAttribute('aria-valuenow'))).toBeCloseTo(597.6);
  fireEvent.keyDown(browser, { key: 'End' });
  expect(browser.getAttribute('aria-valuenow')).toBe('1128');
  const hide = screen.getByRole('button', { name: 'Hide browser' });
  hide.focus();
  expect(container.querySelector('#utility-panel')?.getAttribute('data-expanded')).toBe('false');
  expect(container.querySelector('main')?.getAttribute('aria-hidden')).toBe('false');
  await user.keyboard('{Escape}');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open browser' }));
  expect(container.querySelector('#utility-panel')?.getAttribute('data-open')).toBe('false');
});

it.each([899, 900])(
  'provides an expanded browser and return focus at width %s without changing the Details drawer',
  async (width) => {
    vi.stubGlobal('innerWidth', width);
    vi.spyOn(browserApi, 'state').mockResolvedValue(
      browserState({ status: 'not-started', browserId: null, generation: null, tabs: [] }),
    );
    seedSession();
    const user = userEvent.setup();
    const { container } = renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
    const draft = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    await user.type(draft, 'Mobile draft');
    await user.click(screen.getByRole('button', { name: 'Open browser' }));
    expect(container.querySelector('#utility-panel')?.getAttribute('data-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Hide browser' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Hide browser' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open browser' }));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe(
      'Mobile draft',
    );
    await user.click(screen.getByRole('button', { name: 'Bot details and automations' }));
    expect(container.querySelector('#utility-panel')?.getAttribute('data-browser')).toBe('false');
    expect(container.querySelector('#utility-panel')?.getAttribute('data-expanded')).toBe('false');
  },
);

it('sends Escape to the shared page without closing Browser and returns focus when Escape closes the panel', async () => {
  vi.spyOn(browserApi, 'state').mockResolvedValue(browserState());
  vi.spyOn(browserApi, 'admission').mockResolvedValue({
    token: 'workspace-admission',
    expiresAt: Date.now() + 30000,
  });
  seedSession();
  const sockets = controlBrowser();
  const { container } = renderUi(<Workspace />, '/sessions/trip', '/sessions/:id');
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  act(() => {
    socket.state();
    socket.frame();
  });
  const image = screen.getByRole<HTMLImageElement>('img', { name: 'Bot browser viewport' });
  act(() => loadBrowserImage(image));
  vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 640, 360));
  image.focus();
  fireEvent.keyDown(image, { key: 'Escape' });
  expect(socket.sent.at(-1)).toMatchObject({
    type: 'input',
    input: { kind: 'key', key: 'Escape' },
  });
  expect(container.querySelector('#utility-panel')?.getAttribute('data-open')).toBe('true');
  fireEvent.keyUp(image, { key: 'Escape' });
  act(() => socket.frame(browserFrame({ sequence: 2, jpeg: 'cGVuZGluZw==' })));
  fireEvent.keyDown(image, { key: 'Escape' });
  expect(container.querySelector('#utility-panel')?.getAttribute('data-open')).toBe('true');

  const hide = screen.getByRole('button', { name: 'Hide browser' });
  hide.focus();
  fireEvent.keyDown(hide, { key: 'Escape' });
  expect(container.querySelector('#utility-panel')?.getAttribute('data-open')).toBe('false');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open browser' }));
  expect(socket.sent.at(-1)).toEqual({ type: 'visible', visible: false });
});
