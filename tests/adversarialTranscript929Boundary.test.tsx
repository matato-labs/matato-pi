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

test('latest page inside an active long tool turn retains the working indicator', () => {
  const full = longTurn('working');
  const streaming = new SessionStreaming();
  const { unmount } = render(<Transcript view={streaming.view('chat', full)} />);

  expect(screen.getByRole('status', { name: 'Bot is working' })).toBeTruthy();
  unmount();
  const page = sessionHistory(full, { history_limit: '50' });
  expect(page.history?.start).toBeGreaterThan(0);
  render(<Transcript view={streaming.view('chat', page.view)} start={page.history!.start} />);

  expect(screen.queryByRole('status', { name: 'Bot is working' })).not.toBeNull();
});

test('latest page inside a settled long tool turn does not expose intermediate replies', () => {
  const full = longTurn('settled');
  const streaming = new SessionStreaming();
  const { unmount } = render(<Transcript view={streaming.view('chat', full)} />);

  expect(screen.getByText('Final review')).toBeTruthy();
  expect(screen.queryAllByText(/^Intermediate inspection/)).toHaveLength(0);
  unmount();
  const page = sessionHistory(full, { history_limit: '50' });
  render(<Transcript view={streaming.view('chat', page.view)} start={page.history!.start} />);

  expect(screen.getByText('Final review')).toBeTruthy();
  expect(screen.queryAllByText(/^Intermediate inspection/)).toHaveLength(0);
});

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

test('prepending the missing user does not expose intermediate replies or replace the final reply', () => {
  const full = new SessionStreaming().view('chat', longTurn('settled'));
  const { rerender } = render(
    <Transcript view={{ ...full, messages: full.messages.slice(12) }} start={12} />,
  );
  const reply = screen.getByText('Final review');

  rerender(<Transcript view={full} />);

  expect(screen.getByText('Inspect the repository')).toBeTruthy();
  expect(screen.getByText('Final review')).toBe(reply);
  expect(screen.queryAllByText(/^Intermediate inspection/)).toHaveLength(0);
});

test('a latest page that includes the user boundary preserves normal turn rendering', () => {
  const full = longTurn('settled');
  const page = sessionHistory(full, { history_limit: '100' });
  const streaming = new SessionStreaming();
  render(<Transcript view={streaming.view('chat', page.view)} start={page.history!.start} />);

  expect(screen.getByText('Final review')).toBeTruthy();
  expect(screen.queryAllByText(/^Intermediate inspection/)).toHaveLength(0);
});
