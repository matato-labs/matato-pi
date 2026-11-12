// @vitest-environment jsdom
import { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { Transcript, transcriptItems } from '../src/ui/components/transcript.tsx';
import { sessionView } from './uiFixtures.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('keeps absolute item IDs and the reading position after prepend, then does not follow live output', () => {
  let height = 1000;
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (!this.matches('#messages > [id]')) return new DOMRect(0, 0, 600, 500);

    const first = Number(this.parentElement!.firstElementChild!.id.split('-')[1]);
    const index = Number(this.id.split('-')[1]);
    const position = screen.getByRole('region', { name: 'Conversation transcript' }).scrollTop;

    return new DOMRect(0, (index - first) * 300 - position, 600, 300);
  });
  const loadOlder = vi.fn(async () => {});
  const latest = sessionView({
    messages: [
      { role: 'user', content: 'Latest prompt' },
      { role: 'assistant', content: 'Latest reply' },
    ],
  });
  const expanded = sessionView({
    messages: [
      { role: 'user', content: 'Older prompt' },
      { role: 'assistant', content: 'Older reply' },
      ...latest.messages,
    ],
  });
  expect(transcriptItems(latest, 50).map((item) => item.id)).toEqual(['message-50', 'message-51']);
  expect(transcriptItems(expanded, 48).slice(-2)).toEqual(transcriptItems(latest, 50));
  const { rerender } = render(<Transcript view={latest} start={50} loadOlder={loadOlder} />);
  const node = screen.getByRole('region', { name: 'Conversation transcript' });
  const reply = document.getElementById('message-51');
  node.scrollTop = 100;
  fireEvent.scroll(node);
  expect(loadOlder).toHaveBeenCalledOnce();

  rerender(<Transcript view={latest} start={50} loadOlder={loadOlder} loadingOlder />);
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Loading older messages…' }).disabled,
  ).toBe(true);
  height = 1600;
  rerender(<Transcript view={expanded} start={48} loadOlder={loadOlder} />);
  expect(node.scrollTop).toBe(700);
  expect(document.getElementById('message-51')).toBe(reply);

  height = 1800;
  rerender(
    <Transcript view={{ ...expanded, title: 'Live change' }} start={48} loadOlder={loadOlder} />,
  );
  expect(node.scrollTop).toBe(700);
});

it('offers an explicit retry and does not auto-retry failed or active page reads', () => {
  const loadOlder = vi.fn(async () => {});
  const view = sessionView();
  const { rerender } = render(
    <Transcript view={view} start={50} loadOlder={loadOlder} historyError="Page unavailable" />,
  );
  const node = screen.getByRole('region', { name: 'Conversation transcript' });
  fireEvent.scroll(node);
  expect(loadOlder).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toBe('Page unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }));
  expect(loadOlder).toHaveBeenCalledOnce();
  rerender(<Transcript view={view} start={50} loadOlder={loadOlder} loadingOlder />);
  fireEvent.scroll(node);
  expect(loadOlder).toHaveBeenCalledOnce();
  rerender(<Transcript view={view} start={0} loadOlder={loadOlder} />);
  expect(screen.queryByRole('button', { name: 'Load older messages' })).toBeNull();
});

function ScrollScene({ stage }: { stage: 'initial' | 'queued' | 'reply' }) {
  useLayoutEffect(() => {
    // Deliver the pending browser event after child layout effects, before passive effects.
    if (stage === 'reply')
      screen
        .getByRole('region', { name: 'Conversation transcript' })
        .dispatchEvent(new Event('scroll'));
  }, [stage]);

  return (
    <Transcript
      view={sessionView({ status: 'settled', messages: [{ role: 'assistant', content: stage }] })}
    >
      <span
        id="scroll-geometry"
        data-scroll-height={stage === 'reply' ? 1500 : 1200}
        data-client-height={stage === 'queued' ? 500 : 600}
      />
    </Transcript>
  );
}

it.each([95, 96])(
  'preserves the %ipx follow decision through a queued scroll event and appended content',
  async (gap) => {
    for (const metric of ['scrollHeight', 'clientHeight'] as const) {
      vi.spyOn(HTMLElement.prototype, metric, 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        return Number(this.querySelector<HTMLElement>('#scroll-geometry')?.dataset[metric] ?? 0);
      });
    }

    let position = 0;

    vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(() => position);
    vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation(function (
      this: HTMLElement,
      value: number,
    ) {
      position = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight));
    });

    const { rerender } = await act(() => render(<ScrollScene stage="initial" />));
    const transcript = screen.getByRole('region', { name: 'Conversation transcript' });

    expect(transcript.scrollTop).toBe(600);

    const readingPosition = 600 - gap;

    transcript.scrollTop = readingPosition;
    fireEvent.scroll(transcript);

    await act(() => rerender(<ScrollScene stage="queued" />));

    expect(transcript.scrollTop).toBe(gap === 95 ? 700 : readingPosition);

    await act(() => rerender(<ScrollScene stage="reply" />));

    expect(transcript.scrollTop).toBe(gap === 95 ? 900 : readingPosition);
  },
);
