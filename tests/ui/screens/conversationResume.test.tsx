// @vitest-environment jsdom
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import { openConversation, pendingResponse } from '../../support/ui/conversation.tsx';
import { snapshot, view } from '../../support/ui/fixtures.ts';

it('keeps an accepted message in Up next, not the editor, after an interrupted run', async () => {
  const response = pendingResponse();
  const socket = openConversation(view({ status: 'interrupted' }));
  const user = userEvent.setup();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  await user.type(input, 'New task{Enter}');
  await act(async () => response.resolve(new Response(null, { status: 204 })));

  // Worker discovery and durable queue admission publish separate updates.
  act(() => socket.emit({ type: 'change', sequence: 2, change: { fields: { commands: [] } } }));
  expect(input.value).toBe('');
  act(() =>
    socket.emit({
      type: 'change',
      sequence: 3,
      change: {
        fields: {
          queue: { steering: [], followUp: ['New task'] },
          queued_turns: [{ id: 'accepted', message: 'New task' }],
        },
      },
    }),
  );
  expect(screen.getByText('Up next').parentElement?.textContent).toContain('New task');
  expect(input.value).toBe('');
});

it('confirms a resumed prompt even if older work starts before the queue update arrives', async () => {
  const response = pendingResponse();
  const socket = openConversation(
    view({
      status: 'interrupted',
      queue: { steering: [], followUp: ['Older task'] },
      queued_turns: [{ id: 'older', message: 'Older task' }],
    }),
  );
  const user = userEvent.setup();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });

  await user.type(input, 'New task{Enter}');
  await act(async () => response.resolve(new Response(null, { status: 204 })));

  act(() =>
    socket.emit({
      type: 'snapshot',
      ...snapshot({
        sequence: 4,
        view: view({
          status: 'working',
          messages: [{ role: 'user', content: 'Older task' }],
          queue: { steering: [], followUp: ['New task'] },
          queued_turns: [{ id: 'accepted', message: 'New task' }],
        }),
      }),
    }),
  );

  expect(within(screen.getByRole('log')).queryByText('New task')).toBeNull();
  expect(screen.getByText('Up next').parentElement?.textContent).toContain('New task');
  expect(input.value).toBe('');
  await user.type(input, 'Another task');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Queue follow-up' }).disabled).toBe(
    false,
  );
});
