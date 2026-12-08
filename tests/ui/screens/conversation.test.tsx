// @vitest-environment jsdom
import { act, fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { Conversation } from '../../../src/ui/screens/conversation.tsx';
import { populatedView, snapshot, view } from '../../support/ui/fixtures.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';
import { controlSession, seedSession } from '../../support/ui/socket.ts';

it('renders a live populated conversation after the seeded WebSocket snapshot', async () => {
  seedSession();
  const { container } = renderUi(
    <Conversation id="trip" name="Travel planner" onMetadata={() => {}} />,
  );
  await screen.findByRole('heading', { name: 'Berlin weekend' });
  expect(markup(container)).toMatchSnapshot();
});

it('renders the ready empty conversation', async () => {
  seedSession({ type: 'snapshot', ...snapshot({ view: view() }) });
  const { container } = renderUi(<Conversation id="trip" onMetadata={() => {}} />);
  await screen.findByRole('heading', { name: 'Ready for a task' });
  expect(markup(container)).toMatchSnapshot();
});

it('renders archived conversation history without a composer', async () => {
  seedSession();
  const { container } = renderUi(<Conversation id="trip" readOnly onMetadata={() => {}} />);
  await screen.findByText('This bot is archived. Conversation history is read-only.');
  expect(markup(container)).toMatchSnapshot();
});

it('renders interrupted run notices and an extension input request', async () => {
  seedSession({
    type: 'snapshot',
    ...snapshot({
      view: populatedView({
        status: 'interrupted',
        notices: [{ type: 'warning', message: 'Model changed after reconnect.' }],
        dialog: { id: 'budget', method: 'input', title: 'Travel budget', prefill: '200 EUR' },
      }),
    }),
  });
  const { container } = renderUi(<Conversation id="trip" onMetadata={() => {}} />);
  await screen.findByRole('heading', { name: 'Travel budget' });
  expect(markup(container)).toMatchSnapshot();
});

it('shows validation errors for five seconds from the latest attempt and clears them on navigation', async () => {
  const sockets = controlSession();
  const ui = renderUi(<Conversation id="trip" onMetadata={() => {}} />);
  act(() => sockets[0]!.emit({ type: 'snapshot', ...snapshot() }));
  vi.useFakeTimers();
  const input = screen.getByRole('textbox', { name: 'Message' });
  input.focus();
  fireEvent.change(input, { target: { value: 'a'.repeat(100_001) } });
  const submit = () => fireEvent.submit(input.closest('form')!);
  submit();
  expect(screen.getByRole('alert').textContent).toContain('100 KB');
  expect(document.activeElement).toBe(input);
  await act(() => vi.advanceTimersByTimeAsync(4000));
  submit();
  await act(() => vi.advanceTimersByTimeAsync(4999));
  expect(screen.getByRole('alert').textContent).toContain('100 KB');
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.queryByRole('alert')).toBeNull();

  submit();
  expect(screen.getByRole('alert')).toBeTruthy();
  ui.rerender(<Conversation id="other" onMetadata={() => {}} />);
  act(() => sockets[1]!.emit({ type: 'snapshot', ...snapshot() }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('renders a server subscription failure with retry', async () => {
  seedSession({ type: 'error', sequence: 1, error: 'Conversation not found.' });
  const { container } = renderUi(<Conversation id="trip" onMetadata={() => {}} />);
  await screen.findByRole('alert');
  expect(markup(container)).toMatchSnapshot();
});
