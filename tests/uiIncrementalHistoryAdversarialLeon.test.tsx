// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Transcript, transcriptItems } from '../src/ui/components/transcript.tsx';
import { sessionView } from './uiFixtures.ts';

let height = 2000;
let viewport = 500;
let position = 0;
let above = 0;
let imageLayout = false;

function geometry() {
  height = 2000;
  viewport = 500;
  position = 0;
  above = 0;
  imageLayout = false;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (!this.matches('#messages > [id]')) return new DOMRect(0, 0, 600, viewport);

    const first = Number(this.parentElement!.firstElementChild!.id.split('-')[1]);
    const index = Number(this.id.split('-')[1]);
    const top = imageLayout
      ? index === first
        ? 0
        : 400 + above
      : 700 + (index - first) * 12 + above;

    return new DOMRect(0, top - position, 600, imageLayout ? 100 : 12);
  });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => viewport);
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(() => position);
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation((value: number) => {
    position = Math.max(0, Math.min(value, height - viewport));
  });
}

function page(start: number, end = 125) {
  return sessionView({
    messages: Array.from({ length: end - start }, (_, index) => ({
      role: 'user',
      content: `Message ${start + index}`,
    })),
  });
}

function reading() {
  const node = screen.getByRole('region', { name: 'Conversation transcript' });
  node.scrollTop = 300;
  fireEvent.scroll(node);
  return node;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('mounts an already available initial page at the bottom', () => {
  geometry();
  render(<Transcript view={sessionView()} start={75} />);
  expect(position).toBe(1500);
});

it('allows keyboard older-page loading when the page cannot scroll', async () => {
  geometry();
  height = 300;
  const loadOlder = vi.fn(async () => {});
  render(<Transcript view={sessionView()} start={75} loadOlder={loadOlder} />);
  const user = userEvent.setup();
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Load older messages' }));
  await user.keyboard('{Enter}');
  expect(loadOlder).toHaveBeenCalledOnce();
});

it('does not move a reader for a separate live append', () => {
  geometry();
  const { rerender } = render(<Transcript view={page(75)} start={75} />);
  reading();
  height += 200;
  rerender(<Transcript view={page(75, 126)} start={75} />);
  expect(position).toBe(300);
});

it('preserves the visible message when a history error adds content above it', () => {
  geometry();
  const view = sessionView();
  const loadOlder = async () => {};
  const { rerender } = render(
    <Transcript view={view} start={75} loadOlder={loadOlder} loadingOlder />,
  );
  reading();
  height += 60;
  above += 60;
  rerender(
    <Transcript view={view} start={75} loadOlder={loadOlder} historyError="History unavailable" />,
  );
  expect(position).toBe(360);
});

it('preserves the reading position when a fresh tail snapshot replaces expanded history', () => {
  geometry();
  const { rerender } = render(<Transcript view={page(25)} start={25} />);
  const node = reading();
  node.scrollTop = 1300;
  fireEvent.scroll(node);
  // The reader's message survives the refresh; 600px of earlier history is dropped.
  height = 1400;
  rerender(<Transcript view={page(75)} start={75} />);
  expect(position).toBe(700);
});

it('does not include live content appended below the anchor in prepend compensation', () => {
  geometry();
  const { rerender } = render(<Transcript view={page(75)} start={75} />);
  reading();
  // The same commit adds 600px above and 200px of live output below the reader.
  height += 800;
  rerender(<Transcript view={page(25, 126)} start={25} />);
  expect(position).toBe(900);
});

it('keeps a reader anchored when an image above the visible message finishes loading', () => {
  geometry();
  imageLayout = true;
  render(
    <Transcript
      view={sessionView({
        messages: [
          { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: 'fixture' }] },
          { role: 'assistant', content: 'Visible answer' },
        ],
      })}
      start={75}
    />,
  );
  reading();
  height += 200;
  above += 200;
  fireEvent.load(screen.getByRole('img', { name: 'Attached image 1' }));
  expect(position).toBe(500);
});

it('uses ResizeObserver to preserve a reader and follows resizes only at the bottom', () => {
  geometry();
  const resized = vi.fn<ResizeObserverCallback>();
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resized.mockImplementation(callback);
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  const { unmount } = render(<Transcript view={page(75)} start={75} />);
  const notify = () => resized([], {} as ResizeObserver);

  expect(observe).toHaveBeenCalledTimes(2);
  height += 100;
  notify();
  expect(position).toBe(1600);
  const node = reading();
  const item = document.getElementById('message-75')!;
  const offset = item.getBoundingClientRect().top;
  height += 200;
  above += 200;
  notify();
  expect(item.getBoundingClientRect().top).toBe(offset);
  expect(position).toBe(500);
  height += 200;
  notify();
  expect(position).toBe(500);
  node.scrollTop = height - viewport;
  fireEvent.scroll(node);
  height += 200;
  notify();
  expect(position).toBe(height - viewport);
  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

it('does not fetch another page on a scroll event caused by anchor compensation', () => {
  geometry();
  const loadOlder = vi.fn(async () => {});
  const { rerender } = render(<Transcript view={page(75)} start={75} loadOlder={loadOlder} />);
  const node = reading();
  node.scrollTop = 100;
  fireEvent.scroll(node);
  expect(loadOlder).toHaveBeenCalledOnce();
  height += 600;
  rerender(<Transcript view={page(25)} start={25} loadOlder={loadOlder} />);
  fireEvent.scroll(node);
  expect(loadOlder).toHaveBeenCalledOnce();
});

it('does not display intermediate assistant replies solely because a page splits a long turn', () => {
  const messages = [
    { role: 'user', content: 'Run a long task' },
    ...Array.from({ length: 60 }, (_, index) => ({
      role: 'assistant',
      content: `Progress ${index}`,
    })),
    { role: 'assistant', content: 'Final answer' },
  ];
  const full = transcriptItems(sessionView({ messages }));
  const tail = transcriptItems(sessionView({ messages: messages.slice(12) }), 12);
  const visible = (items: ReturnType<typeof transcriptItems>) =>
    items.filter((item) => item.kind === 'message' && item.role === 'agent');
  expect(visible(tail)).toEqual(visible(full));
});
