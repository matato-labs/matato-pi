// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { browserApi } from '../../../src/ui/browserApi.ts';
import { BrowserPanel } from '../../../src/ui/components/browserPanel.tsx';
import { browserFrame, browserState, controlBrowser, loadBrowserImage } from '../browserFixture.ts';
import { renderUi } from '../../support/ui/render.tsx';

function seedBrowser() {
  vi.spyOn(browserApi, 'state').mockResolvedValue(browserState());
  vi.spyOn(browserApi, 'admission').mockResolvedValue({
    token: 'one-use-admission',
    expiresAt: Date.now() + 30000,
  });
  return controlBrowser();
}

function panel(sessionId = 'trip') {
  return <BrowserPanel sessionId={sessionId} renderHeader={(controls) => controls} />;
}

function loadedImage() {
  const image = screen.getByRole<HTMLImageElement>('img', { name: 'Bot browser viewport' });
  act(() => loadBrowserImage(image));
  vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 640, 360));
  image.setPointerCapture = () => {};
  image.releasePointerCapture = () => {};
  return image;
}

it('reads metadata without launching and admits only through an empty same-origin POST and first socket message', async () => {
  let state = browserState({ browserId: null, generation: null, tabs: [], status: 'not-started' });
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    expect(options?.credentials).toBe('same-origin');
    if (path.endsWith('/admission')) {
      expect(options?.method).toBe('POST');
      expect(options?.body).toBe('{}');
      return new Response(
        JSON.stringify({ token: 'private-admission', expiresAt: Date.now() + 30000 }),
      );
    }
    expect(path).toBe('/api/ui/sessions/trip/browser');
    expect(options?.method).toBe('GET');
    return new Response(JSON.stringify(state));
  });
  vi.stubGlobal('fetch', fetcher);
  const sockets = controlBrowser();
  const first = renderUi(panel());
  await screen.findByText('Ask this bot to browse a website.');
  expect(sockets).toHaveLength(0);
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/ui/sessions/trip/browser']);
  first.unmount();

  state = browserState();
  renderUi(panel());
  await waitFor(() => expect(sockets).toHaveLength(1));
  expect(sockets[0]!.url).toBe('ws://localhost:3000/api/ui/sessions/trip/browser/view');
  expect(sockets[0]!.sent).toEqual([{ type: 'admit', token: 'private-admission' }]);
  expect(localStorage.length).toBe(0);
});

it('sends input directly to a page filling the sidebar, without a text form', async () => {
  const sockets = seedBrowser();
  renderUi(panel());
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  act(() => {
    socket.state();
    // The private-web client can have a different clock from the backend.
    socket.frame(browserFrame({ capturedAt: Date.now() - 60000 }));
  });
  const viewport = screen.getByRole('img', { name: 'Bot browser viewport' });
  fireEvent.pointerDown(viewport, { button: 0, clientX: 340, clientY: 210 });
  expect(socket.sent.filter((message) => message.type === 'input')).toEqual([]);

  const image = loadedImage();
  expect(socket.sent.at(-1)).toMatchObject({ type: 'displayed', sequence: 1, targetId: 'tab-one' });
  vi.mocked(image.getBoundingClientRect).mockReturnValue(new DOMRect(20, 30, 360, 900));
  fireEvent.pointerDown(image, { button: 0, clientX: 200, clientY: 480 });
  fireEvent.pointerUp(image, { button: 0, clientX: 200, clientY: 480 });
  expect(screen.queryByLabelText('Text for the selected page field')).toBeNull();

  expect(socket.sent.filter((message) => message.type === 'input')).toMatchObject([
    {
      type: 'input',
      generation: 'generation-one',
      browserId: 'browser-one',
      targetId: 'tab-one',
      sequence: 1,
      scale: 0.5,
      offsetX: 20,
      offsetY: 30,
      input: { kind: 'pointer', action: 'down', x: 360, y: 640 },
    },
    { input: { kind: 'pointer', action: 'up', x: 360, y: 640 } },
  ]);
  fireEvent.keyDown(image, { key: 'a' });
  fireEvent.keyUp(image, { key: 'a' });
  expect(socket.sent.slice(-2)).toMatchObject([
    { input: { kind: 'key', action: 'down', key: 'a' } },
    { input: { kind: 'key', action: 'up', key: 'a' } },
  ]);
});

it('accepts new input after reconnect without replaying old input', async () => {
  const sockets = seedBrowser();
  const first = renderUi(panel());
  await waitFor(() => expect(sockets).toHaveLength(1));
  const old = sockets[0]!;
  act(() => {
    old.state();
    old.frame();
  });
  fireEvent.keyDown(loadedImage(), { key: 'Enter' });
  expect(old.sent.at(-1)).toMatchObject({ type: 'input', input: { kind: 'key', key: 'Enter' } });
  act(() => old.close());
  expect(screen.getByText(/Reconnecting viewer/)).toBeTruthy();
  expect(screen.getByText(/Stale image/)).toBeTruthy();
  await waitFor(() => expect(sockets).toHaveLength(2));
  const next = sockets[1]!;
  act(() => {
    next.state();
  });
  expect(screen.getByText(/Stale image/)).toBeTruthy();
  act(() => {
    next.frame();
  });
  const image = loadedImage();
  act(() => old.frame(browserFrame({ jpeg: 'b2xkLWZyYW1l', sequence: 90 })));
  expect(image.src).not.toContain('b2xkLWZyYW1l');
  expect(next.sent.map((message) => message.type)).toEqual(['admit', 'displayed']);
  first.unmount();
  expect(next.sent.at(-1)).toEqual({ type: 'visible', visible: false });
  expect(next.readyState).toBe(3);

  renderUi(panel());
  await waitFor(() => expect(sockets).toHaveLength(3));
  const reopened = sockets[2]!;
  act(() => {
    reopened.state();
    reopened.frame();
  });
  const reopenedImage = loadedImage();
  expect(reopened.sent.map((message) => message.type)).toEqual(['admit', 'displayed']);
  fireEvent.keyDown(reopenedImage, { key: 'Enter' });
  expect(reopened.sent.at(-1)).toMatchObject({
    type: 'input',
    input: { kind: 'key', key: 'Enter' },
  });
});

it('shows loading only for the viewed tab, and clears it when that page loads', async () => {
  const sockets = seedBrowser();
  const user = userEvent.setup();
  renderUi(panel());
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  const state = browserState();
  const pending = {
    ...state,
    tabs: state.tabs.map((tab) => (tab.targetId === 'tab-two' ? { ...tab, loading: true } : tab)),
  };

  act(() => socket.state(pending));
  expect(screen.queryByText('Loading page…')).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Popup fixture' }));
  act(() => socket.state(pending, 'tab-two'));
  expect(screen.getByText('Loading page…').getAttribute('role')).toBe('status');

  act(() => socket.state(state, 'tab-two'));
  expect(screen.queryByText('Loading page…')).toBeNull();
});

it('clears pixels synchronously for tab, browser, generation, and session changes and ignores late old frames', async () => {
  const sockets = seedBrowser();
  const user = userEvent.setup();
  const rendered = renderUi(panel());
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  act(() => {
    socket.state();
    socket.frame();
  });
  const oldImage = loadedImage();
  await user.click(screen.getByRole('tab', { name: 'Popup fixture' }));
  expect(screen.queryByRole('img', { name: 'Bot browser viewport' })).toBeNull();
  expect(socket.sent.at(-1)).toEqual({ type: 'select', targetId: 'tab-two' });
  act(() => {
    socket.frame(browserFrame({ sequence: 2 }));
    loadBrowserImage(oldImage);
  });
  expect(screen.queryByRole('img', { name: 'Bot browser viewport' })).toBeNull();
  act(() => {
    socket.state(browserState(), 'tab-two');
    socket.frame(browserFrame({ sequence: 3, targetId: 'tab-two' }));
  });
  loadedImage();

  const changed = browserState({ generation: 'generation-two', browserId: 'browser-two' });
  act(() => socket.state(changed));
  expect(screen.queryByRole('img', { name: 'Bot browser viewport' })).toBeNull();
  act(() => socket.frame(browserFrame({ sequence: 4 })));
  expect(screen.queryByRole('img', { name: 'Bot browser viewport' })).toBeNull();
  act(() =>
    socket.frame(
      browserFrame({
        generation: 'generation-two',
        browserId: 'browser-two',
        sequence: 1,
        jpeg: 'bmV3LWZyYW1l',
      }),
    ),
  );
  expect(screen.getByRole<HTMLImageElement>('img', { name: 'Bot browser viewport' }).src).toContain(
    'bmV3LWZyYW1l',
  );
  act(() =>
    socket.state(browserState({ generation: 'generation-two', browserId: 'browser-three' })),
  );
  expect(screen.queryByRole('img', { name: 'Bot browser viewport' })).toBeNull();
  act(() =>
    socket.frame(
      browserFrame({ generation: 'generation-two', browserId: 'browser-two', sequence: 2 }),
    ),
  );
  expect(screen.queryByRole('img', { name: 'Bot browser viewport' })).toBeNull();
  act(() =>
    socket.frame(
      browserFrame({ generation: 'generation-two', browserId: 'browser-three', sequence: 1 }),
    ),
  );
  expect(screen.getByRole('img', { name: 'Bot browser viewport' })).toBeTruthy();

  rendered.rerender(panel('other-session'));
  expect(screen.queryByRole('img', { name: 'Bot browser viewport' })).toBeNull();
  act(() => socket.frame(browserFrame({ sequence: 5 })));
  expect(screen.queryByRole('img', { name: 'Bot browser viewport' })).toBeNull();
});

it('shows a surviving tab when a popup closes during selection', async () => {
  const sockets = seedBrowser();
  const user = userEvent.setup();
  renderUi(panel());
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  act(() => {
    socket.state();
    socket.frame();
  });
  loadedImage();
  await user.click(screen.getByRole('tab', { name: 'Popup fixture' }));

  act(() => {
    socket.state(browserState({ tabs: [browserState().tabs[0]!] }));
    socket.frame(browserFrame({ sequence: 2, targetId: 'tab-two' }));
  });
  expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Disposable fixture');
  expect(screen.queryByRole('img', { name: 'Bot browser viewport' })).toBeNull();
  act(() => socket.frame(browserFrame({ sequence: 3 })));
  loadedImage();
  expect(socket.sent.at(-1)).toMatchObject({ type: 'displayed', sequence: 3, targetId: 'tab-one' });
});

it('acknowledges identical loaded stills but not old loads and pauses capture while the document is hidden', async () => {
  const sockets = seedBrowser();
  renderUi(panel());
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  act(() => {
    socket.state();
    socket.frame();
  });
  const image = loadedImage();
  act(() => socket.frame(browserFrame({ sequence: 2 })));
  expect(socket.sent.at(-1)).toMatchObject({ type: 'displayed', sequence: 2 });
  act(() => socket.frame(browserFrame({ sequence: 3, jpeg: 'bmV3LWltYWdl' })));
  fireEvent.load(image);
  expect(socket.sent.at(-1)).toMatchObject({ type: 'displayed', sequence: 2 });
  loadedImage();
  expect(socket.sent.at(-1)).toMatchObject({ type: 'displayed', sequence: 3 });
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(socket.sent.at(-1)).toEqual({ type: 'visible', visible: false });
  expect(socket.readyState).toBe(3);
  expect(screen.getByText(/capture paused/)).toBeTruthy();
  hidden.mockReturnValue(false);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  await waitFor(() => expect(sockets).toHaveLength(2));
  expect(sockets[1]!.sent).toEqual([{ type: 'admit', token: 'one-use-admission' }]);
});

it('releases canceled gestures and keys with their original physical identity', async () => {
  const sockets = seedBrowser();
  renderUi(panel());
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  act(() => {
    socket.state();
    socket.frame();
  });
  const image = loadedImage();
  fireEvent.pointerDown(image, { pointerId: 1, button: 2, clientX: 340, clientY: 210 });
  fireEvent.pointerCancel(image, { pointerId: 1 });
  fireEvent.lostPointerCapture(image, { pointerId: 1 });
  fireEvent.pointerDown(image, { pointerId: 2, button: 0, clientX: 340, clientY: 210 });
  fireEvent.lostPointerCapture(image, { pointerId: 2 });
  fireEvent.pointerUp(image, { pointerId: 2, button: 0, clientX: 340, clientY: 210 });

  fireEvent.keyDown(image, { code: 'ShiftLeft', key: 'Shift' });
  fireEvent.keyDown(image, { code: 'ShiftRight', key: 'Shift' });
  fireEvent.keyUp(image, { code: 'ShiftLeft', key: 'Shift' });
  fireEvent.keyDown(image, { code: 'KeyA', key: 'A' });
  fireEvent.keyUp(image, { code: 'ShiftRight', key: 'Shift' });
  fireEvent.keyUp(image, { code: 'KeyA', key: 'a' });
  fireEvent.keyDown(image, { code: 'KeyB', key: 'B' });
  fireEvent.blur(image);
  fireEvent.keyUp(image, { code: 'KeyB', key: 'b' });

  expect(socket.sent.filter((message) => message.type === 'input')).toMatchObject([
    { input: { kind: 'pointer', action: 'down', button: 'right' } },
    { input: { kind: 'pointer', action: 'cancel', button: 'right' } },
    { input: { kind: 'pointer', action: 'down', button: 'left' } },
    { input: { kind: 'pointer', action: 'cancel', button: 'left' } },
    { input: { kind: 'key', action: 'down', key: 'Shift' } },
    { input: { kind: 'key', action: 'down', key: 'Shift' } },
    { input: { kind: 'key', action: 'down', key: 'A' } },
    { input: { kind: 'key', action: 'up', key: 'Shift' } },
    { input: { kind: 'key', action: 'up', key: 'A' } },
    { input: { kind: 'key', action: 'down', key: 'B' } },
    { input: { kind: 'key', action: 'up', key: 'B' } },
  ]);
});

it('routes explicit keyboard, scroll, paste, and JavaScript dialog answers without accepting composition', async () => {
  const sockets = seedBrowser();
  const user = userEvent.setup();
  renderUi(
    <>
      <button id="hide-browser-button" type="button">
        Hide browser
      </button>
      {panel()}
    </>,
  );
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  const state = browserState();
  act(() => {
    socket.state(state);
    socket.frame();
  });
  const image = loadedImage();
  fireEvent.keyDown(image, { key: 'Enter' });
  fireEvent.keyUp(image, { key: 'Enter' });
  fireEvent.wheel(image, { clientX: 340, clientY: 210, deltaY: 120, deltaX: 0 });
  fireEvent.paste(image, { clipboardData: { getData: () => 'user-initiated-paste' } });
  expect(socket.sent.filter((message) => message.type === 'input')).toMatchObject([
    { input: { kind: 'key', action: 'down', key: 'Enter' } },
    { input: { kind: 'key', action: 'up', key: 'Enter' } },
    { input: { kind: 'scroll', x: 360, y: 640, deltaY: 120 } },
    { input: { kind: 'text', text: 'user-initiated-paste' } },
  ]);
  fireEvent.keyDown(image, { key: 'Process', isComposing: true });
  expect(screen.getByText(/IME and composed keyboard input are not supported/)).toBeTruthy();
  expect(socket.sent.filter((message) => message.type === 'input')).toHaveLength(4);
  image.focus();
  fireEvent.keyDown(image, { key: 'Shift', shiftKey: true });
  fireEvent.keyDown(image, { key: 'Escape', shiftKey: true });
  expect(document.activeElement?.id).toBe('hide-browser-button');
  expect(socket.sent.at(-1)).toMatchObject({ input: { kind: 'key', action: 'up', key: 'Shift' } });
  expect(socket.sent.filter((message) => message.type === 'input')).toHaveLength(6);
  state.tabs[0]!.dialog = {
    id: 1,
    type: 'prompt',
    message: 'Disposable fixture prompt',
    defaultValue: '',
  };
  act(() => socket.state(state));
  fireEvent.keyDown(image, { key: 'Enter' });
  fireEvent.wheel(image, { clientX: 340, clientY: 210, deltaY: 120, deltaX: 0 });
  expect(socket.sent.filter((message) => message.type === 'input')).toHaveLength(6);
  vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 4000);
  vi.mocked(image.getBoundingClientRect).mockReturnValue(new DOMRect(20, -100, 640, 360));
  image.focus();
  fireEvent.keyDown(image, { key: 'Escape', shiftKey: true });
  expect(document.activeElement?.id).toBe('hide-browser-button');
  const response = screen.getByLabelText<HTMLInputElement>('Dialog response');
  response.focus();
  fireEvent.keyDown(response, { key: 'Escape', shiftKey: true });
  expect(document.activeElement?.id).toBe('hide-browser-button');
  expect(socket.sent.filter((message) => message.type === 'input')).toHaveLength(6);
  fireEvent.change(response, { target: { value: 'disposable-answer' } });
  const beforeAnswer = socket.sent.length;
  await user.dblClick(screen.getByRole('button', { name: 'Accept website dialog' }));
  expect(socket.sent.at(-1)).toMatchObject({
    type: 'input',
    input: { kind: 'dialog', dialogId: 1, accept: true, text: 'disposable-answer' },
    offsetY: -100,
  });
  expect(response.value).toBe('');
  await user.click(screen.getByRole('button', { name: 'Dismiss website dialog' }));
  expect(socket.sent).toHaveLength(beforeAnswer + 1);

  state.tabs[0]!.dialog = { ...state.tabs[0]!.dialog!, id: 2 };
  act(() => socket.state(state));
  await user.click(screen.getByRole('button', { name: 'Dismiss website dialog' }));
  expect(socket.sent.at(-1)).toMatchObject({
    type: 'input',
    input: { kind: 'dialog', dialogId: 2, accept: false },
  });
  act(() => socket.emit({ type: 'error', code: 'action_unavailable' }));
  expect(screen.getByRole('alert').textContent).toContain('not retried');
  act(() => socket.state(browserState()));
});

it('blocks input with an uncertain browser and presents recovery without retrying actions', async () => {
  const sockets = seedBrowser();
  const user = userEvent.setup();
  const end = vi
    .spyOn(browserApi, 'end')
    .mockRejectedValueOnce(new Error('Browser runtime changed; no runtime ended'))
    .mockResolvedValue(undefined);
  renderUi(panel());
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0]!;
  vi.useFakeTimers();
  try {
    act(() => {
      socket.state(browserState({ status: 'uncertain' }));
      socket.frame();
    });
    const badge = screen.getByRole('button', { name: 'Browser paused' });
    expect(badge.getAttribute('aria-expanded')).toBe('true');
    act(() => vi.advanceTimersByTime(8000));
    expect(badge.getAttribute('aria-expanded')).toBe('false');
  } finally {
    vi.useRealTimers();
  }
  const badge = screen.getByRole('button', { name: 'Browser paused' });
  await user.click(badge);
  expect(badge.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('Check the website before trying again.')).toBeTruthy();
  const image = loadedImage();
  fireEvent.keyDown(image, { key: 'Enter' });
  expect(image.tabIndex).toBe(-1);
  expect(socket.sent.some((message) => message.type === 'input')).toBe(false);
  act(() => socket.state(browserState({ status: 'unsupported' })));
  expect(screen.getByText(/Linux browser sandbox and isolated network prerequisites/)).toBeTruthy();
  expect(screen.queryByRole('img', { name: 'Bot browser viewport' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'End runtime' }));
  await user.click(screen.getByRole('button', { name: 'Cancel end runtime' }));
  expect(end).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'End runtime' }));
  act(() =>
    socket.state(
      browserState({
        status: 'unsupported',
        generation: 'generation-two',
        browserId: 'browser-two',
      }),
    ),
  );
  await user.click(screen.getByRole('button', { name: 'Confirm end runtime' }));
  await waitFor(() =>
    expect(end).toHaveBeenCalledWith('trip', {
      generation: 'generation-one',
      browserId: 'browser-one',
    }),
  );
  await screen.findByText('Browser runtime changed; no runtime ended');
  await user.click(screen.getByRole('button', { name: 'Cancel end runtime' }));
  await user.click(screen.getByRole('button', { name: 'End runtime' }));
  await user.click(screen.getByRole('button', { name: 'Confirm end runtime' }));
  await waitFor(() =>
    expect(end).toHaveBeenLastCalledWith('trip', {
      generation: 'generation-two',
      browserId: 'browser-two',
    }),
  );
  expect(end).toHaveBeenCalledTimes(2);
  expect(socket.sent.some((message) => message.type === 'input')).toBe(false);
});
