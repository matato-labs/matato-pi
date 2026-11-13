// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import { Conversation } from '../../../src/ui/screens/conversation.tsx';
import { populatedView, snapshot, view } from '../../support/ui/fixtures.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';
import { seedSession } from '../../support/ui/socket.ts';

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

it('renders a server subscription failure with retry', async () => {
  seedSession({ type: 'error', sequence: 1, error: 'Conversation not found.' });
  const { container } = renderUi(<Conversation id="trip" onMetadata={() => {}} />);
  await screen.findByRole('alert');
  expect(markup(container)).toMatchSnapshot();
});
