// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';

import { hydrate, newView } from '../src/domain/sessions/state.ts';
import { SessionStreaming } from '../src/domain/sessions/streaming.ts';
import type { Message, SessionView } from '../src/domain/sessions/types.ts';
import { sessionHistory } from '../src/server/api/sessionHistory.ts';
import { Transcript } from '../src/ui/components/transcript.tsx';

afterEach(cleanup);

function longTurn(status: SessionView['status']): SessionView {
  const messages: Array<Message> = [{ role: 'user', content: 'Inspect the repository' }];

  for (let index = 0; index < 30; index++) {
    messages.push(
      {
        role: 'assistant',
        content: [
          { type: 'text', text: `Intermediate inspection ${index}` },
          { type: 'toolCall', id: `call-${index}`, name: 'bash', arguments: { command: 'pwd' } },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: `call-${index}`,
        toolName: 'bash',
        content: [{ type: 'text', text: '/workspace' }],
      },
    );
  }

  if (status === 'settled') messages.push({ role: 'assistant', content: 'Final review' });

  return { ...hydrate(newView(), messages), status };
}

test.each(['working', 'settled'] as const)(
  'long %s tool turns retain their rendering and final reply identity across page boundaries',
  (status) => {
    const full = longTurn(status);
    const streaming = new SessionStreaming();
    const { unmount } = render(<Transcript view={streaming.view('chat', full)} />);
    if (status === 'settled') expect(screen.getByText('Final review')).toBeTruthy();
    expect(screen.queryAllByText(/^Intermediate inspection/)).toHaveLength(0);
    if (status === 'working')
      expect(screen.getByRole('status', { name: 'Bot is working' })).toBeTruthy();

    unmount();

    const pages = ['50', '100'].map((limit) => sessionHistory(full, { history_limit: limit }));
    expect(pages.map((page) => page.history?.start)).toEqual([full.messages.length - 50, 0]);
    pages.push({
      view: { ...full, messages: full.messages.slice(12) },
      history: { start: 12, end: full.messages.length, total: full.messages.length },
    });
    for (const page of pages) {
      const mounted = render(
        <Transcript view={streaming.view('chat', page.view)} start={page.history!.start} />,
      );
      const reply = status === 'settled' ? screen.getByText('Final review') : null;
      expect(screen.queryAllByText(/^Intermediate inspection/)).toHaveLength(0);
      if (status === 'working')
        expect(screen.getByRole('status', { name: 'Bot is working' })).toBeTruthy();

      mounted.rerender(<Transcript view={streaming.view('chat', full)} start={0} />);
      expect(screen.queryAllByText(/^Intermediate inspection/)).toHaveLength(0);
      expect(screen.getByText('Inspect the repository')).toBeTruthy();
      if (status === 'settled') expect(screen.getByText('Final review')).toBe(reply);
      mounted.unmount();
    }
  },
);

test('a page containing only a tool result still retains active work', () => {
  render(
    <Transcript
      view={{
        ...new SessionStreaming().view('chat', longTurn('working')),
        messages: [{ role: 'toolResult', content: 'Tool finished' }],
      }}
      start={61}
    />,
  );

  expect(screen.getByRole('status', { name: 'Bot is working' })).toBeTruthy();
  expect(screen.queryByText('Tool finished')).toBeNull();
});
