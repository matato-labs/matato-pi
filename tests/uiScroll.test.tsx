// @vitest-environment jsdom
import { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { Transcript } from '../src/ui/components/transcript.tsx';
import { sessionView } from './uiFixtures.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
