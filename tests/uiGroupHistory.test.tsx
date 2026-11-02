// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { GroupHistory } from '../src/ui/screens/groups.js';
import type { GroupSnapshot } from '../src/ui/groupsApi.js';

const snapshot: GroupSnapshot = {
  group: {
    id: 'retained',
    name: 'Retained history',
    archived_at: null,
    inserted_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    members: [],
  },
  messages: Array.from({ length: 40 }, (_, index) => ({
    id: `message-${index}`,
    group_id: 'retained',
    sequence: index + 1,
    role: 'agent',
    agent_id: 1,
    author_name: 'Planner',
    text: `Reply ${index}`,
    reply_to_id: null,
    inserted_at: '2026-01-01T00:00:00Z',
  })),
  jobs: [],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('opens retained history at the bottom and follows replies only within the 96px boundary', () => {
  const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  const view = render(<GroupHistory snapshot={snapshot} />);
  const history = screen.getByRole('region', { name: 'Group message history' });

  expect(history.scrollTop).toBe(2000);
  history.scrollTop = 1504;
  fireEvent.scroll(history);
  height.mockReturnValue(2200);
  view.rerender(<GroupHistory snapshot={{ ...snapshot }} />);
  expect(history.scrollTop).toBe(1504);
  history.scrollTop = 1705;
  fireEvent.scroll(history);
  height.mockReturnValue(2400);
  view.rerender(<GroupHistory snapshot={{ ...snapshot }} />);
  expect(history.scrollTop).toBe(2400);
});

it('announces additions in a polite log without replacing existing polled messages', () => {
  const view = render(<GroupHistory snapshot={snapshot} />);
  const log = screen.getByRole('log', { name: 'Group messages' });
  const retained = screen.getByText('Reply 0');

  expect(log.getAttribute('aria-live')).toBe('polite');
  expect(log.getAttribute('aria-relevant')).toBe('additions text');
  const reply = { ...snapshot.messages[0]!, id: 'new-reply', sequence: 41, text: 'New reply' };

  view.rerender(
    <GroupHistory snapshot={{ ...snapshot, messages: [...snapshot.messages, reply] }} />,
  );
  expect(screen.getByText('Reply 0')).toBe(retained);
  expect(log.contains(screen.getByText('New reply'))).toBe(true);
  view.rerender(
    <GroupHistory snapshot={{ ...snapshot, messages: [...snapshot.messages, reply] }} />,
  );
  expect(screen.getAllByText('New reply')).toHaveLength(1);
  expect(screen.getByText('Reply 0')).toBe(retained);
});
