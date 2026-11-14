// @vitest-environment jsdom
import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import type { SessionView } from '../../../src/ui/apiTypes.ts';
import { Conversation } from '../../../src/ui/screens/conversation.tsx';
import { snapshot, view } from '../../support/ui/fixtures.ts';
import { renderUi } from '../../support/ui/render.tsx';
import { controlSession } from '../../support/ui/socket.ts';

function openConversation(current: SessionView = view()) {
  const sockets = controlSession();
  renderUi(<Conversation id="trip" onMetadata={() => {}} />);
  const socket = sockets[0]!;
  act(() => socket.emit({ type: 'snapshot', ...snapshot({ view: current }) }));
  return socket;
}

function pendingResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  const request = vi.fn<typeof fetch>().mockReturnValue(promise);
  vi.stubGlobal('fetch', request);
  return { request, resolve };
}

it.each(['settled', 'working'] as const)(
  'submits one %s command and clears only the submitted draft after success',
  async (status) => {
    const response = pendingResponse();
    const socket = openConversation(view({ status }));
    const user = userEvent.setup();
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    await user.type(input, '  Plan Berlin  ');
    const send = screen.getByRole<HTMLButtonElement>('button', {
      name: status === 'working' ? 'Queue follow-up' : 'Send',
    });
    await user.click(send);
    expect(response.request).toHaveBeenCalledExactlyOnceWith('/api/ui/sessions/trip/command', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: status === 'working' ? 'follow_up' : 'prompt',
        message: 'Plan Berlin',
      }),
    });
    expect(send.disabled).toBe(true);
    expect(input.disabled).toBe(false);
    expect(input.value).toBe('  Plan Berlin  ');
    await user.click(send);
    await user.type(input, '{Enter}');
    fireEvent.submit(input.closest('form')!);
    expect(response.request).toHaveBeenCalledTimes(1);

    const latest = status === 'working' ? 'New draft 日本語 🧪\nsecond line' : '';
    if (latest) fireEvent.change(input, { target: { value: latest } });
    await act(async () => response.resolve(new Response(null, { status: 204 })));
    expect(socket.sent).toEqual([{ type: 'snapshot' }]);
    expect(input.value).toBe(latest);
    expect(localStorage.getItem('pi-draft:trip')).toBe(latest || null);
    await act(async () =>
      socket.emit({ type: 'snapshot', ...snapshot({ sequence: 2, view: view({ status }) }) }),
    );
    expect(send.getAttribute('aria-busy')).toBe('false');
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

it('preserves the latest edited draft after rejection and retries that draft', async () => {
  const response = pendingResponse();
  const socket = openConversation();
  const user = userEvent.setup();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  await user.type(input, 'Original request{Enter}');
  const latest = '  Revised 日本語 🧪\nkeep this whitespace  ';
  fireEvent.change(input, { target: { value: latest } });
  await act(async () =>
    response.resolve(new Response(JSON.stringify({ error: 'Pi unavailable' }), { status: 503 })),
  );
  expect(screen.getByRole('alert').textContent).toBe('Pi unavailable');
  expect(input.value).toBe(latest);
  expect(socket.sent).toEqual([]);
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(localStorage.getItem('pi-draft:trip')).toBe(latest);

  response.request.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(response.request).toHaveBeenCalledTimes(2);
  expect(response.request.mock.calls[1]).toEqual([
    '/api/ui/sessions/trip/command',
    expect.objectContaining({ body: JSON.stringify({ type: 'prompt', message: latest.trim() }) }),
  ]);
  expect(input.value).toBe('');
  await act(async () =>
    socket.emit({ type: 'snapshot', ...snapshot({ sequence: 2, view: view() }) }),
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(localStorage.getItem('pi-draft:trip')).toBeNull();
});

it('edits a queued turn through the API and returns focus to the latest draft', async () => {
  const response = pendingResponse();
  const socket = openConversation(
    view({
      status: 'working',
      queue: { steering: [], followUp: ['Visit museums'] },
      queued_turns: [{ id: 'queued-trip', message: 'Visit museums' }],
    }),
  );
  const user = userEvent.setup();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  await user.type(input, 'Original draft');
  await user.click(screen.getByRole('button', { name: 'Edit queued message' }));
  expect(response.request).toHaveBeenCalledWith(
    '/api/ui/sessions/trip/queue/queued-trip',
    expect.objectContaining({ method: 'DELETE' }),
  );
  fireEvent.change(input, { target: { value: 'Latest draft' } });
  await act(async () => response.resolve(new Response(null, { status: 204 })));
  expect(input.value).toBe('Visit museums\n\nLatest draft');
  await act(async () =>
    socket.emit({
      type: 'snapshot',
      ...snapshot({ sequence: 2, view: view({ status: 'working' }) }),
    }),
  );
  expect(document.activeElement).toBe(input);
  expect(screen.queryByRole('button', { name: 'Edit queued message' })).toBeNull();
});

it('answers an extension dialog once and restores composer focus after refresh removes it', async () => {
  const response = pendingResponse();
  const socket = openConversation();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  input.focus();
  act(() =>
    socket.emit({
      type: 'change',
      sequence: 2,
      change: { fields: { dialog: { id: 'budget', method: 'input', title: 'Travel budget' } } },
    }),
  );
  const user = userEvent.setup();
  const answer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your response' });
  await user.type(answer, '200 EUR');
  await user.click(screen.getByRole('button', { name: 'Send response' }));
  fireEvent.submit(answer.closest('form')!);
  expect(answer.disabled).toBe(true);
  expect(response.request).toHaveBeenCalledExactlyOnceWith(
    '/api/ui/sessions/trip/respond',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ type: 'extension_ui_response', id: 'budget', value: '200 EUR' }),
    }),
  );
  await act(async () => response.resolve(new Response(null, { status: 204 })));
  expect(socket.sent).toEqual([{ type: 'snapshot' }]);
  await act(async () =>
    socket.emit({ type: 'snapshot', ...snapshot({ sequence: 3, view: view() }) }),
  );
  expect(screen.queryByRole('textbox', { name: 'Your response' })).toBeNull();
  expect(document.activeElement).toBe(input);
});
