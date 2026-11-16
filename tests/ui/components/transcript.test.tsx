// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { Transcript } from '../../../src/ui/components/transcript.tsx';
import { populatedView, view } from '../../support/ui/fixtures.ts';
import { renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders the ready empty transcript', () => {
  expect(staticUi(<Transcript view={view()} />)).toMatchSnapshot();
});

it('renders user messages, markdown replies, images and code blocks', () => {
  const current = populatedView();
  current.messages[0] = {
    role: 'user',
    content: [
      { type: 'text', text: 'Plan a weekend in Berlin.' },
      { type: 'image', data: 'dHJpcA==', mimeType: 'image/png' },
    ],
  };
  current.messages.push({ role: 'assistant', content: '\n\n```sh\necho Berlin\n```' });
  expect(staticUi(<Transcript view={current} />)).toMatchSnapshot();
});

it('shows local dates after agent Copy and before user Copy', () => {
  const timestamp = new Date(2026, 0, 5, 9, 7).getTime();
  const { container } = renderUi(
    <Transcript
      view={view({
        messages: [
          { role: 'user', content: 'Hello', timestamp },
          { role: 'assistant', content: [{ type: 'text', text: 'Hi' }], timestamp },
          { role: 'user', content: 'No date' },
          { role: 'assistant', content: 'String reply', timestamp },
          { role: 'user', content: 'Invalid date', timestamp: Number.NaN },
        ],
      })}
    />,
  );
  const dates = container.querySelectorAll('time');
  expect(dates).toHaveLength(3);
  for (const [index, date] of dates.entries()) {
    expect(date.textContent).toBe('05-01 09:07');
    expect(date.getAttribute('datetime')).toBe(new Date(timestamp).toISOString());
    const copy = index === 0 ? date.nextElementSibling : date.previousElementSibling;
    expect(copy?.querySelector('button')?.getAttribute('aria-label')).toBe('Copy message');
    expect(Array.from(date.parentElement!.children)).toEqual(
      index === 0 ? [date, copy] : [copy, date],
    );
  }
  expect(container.querySelectorAll('button[aria-label="Copy message"]')).toHaveLength(5);
});

it('renders active thinking without exposing tool traces as replies', () => {
  const current = view({
    status: 'working',
    messages: [{ role: 'user', content: 'Check travel alerts.' }],
    partial: {
      blocks: {
        '0': { type: 'thinking', content: 'Checking current travel alerts.' },
        '1': { type: 'text', content: 'Unfinished reply' },
      },
    },
  });
  expect(staticUi(<Transcript view={current} />)).toMatchSnapshot();
});

it('renders errors and retries older history with an accessible loading action', () => {
  const current = view({
    status: 'failed',
    error: 'The provider is unavailable.',
    messages: [
      { role: 'user', content: 'Check travel alerts.' },
      { role: 'assistant', stopReason: 'error', errorMessage: 'Request timed out.' },
    ],
  });
  const loadOlder = vi.fn(async () => {});
  const transcript = (
    <Transcript
      view={current}
      start={50}
      loadOlder={loadOlder}
      historyError="Could not load older messages."
    />
  );
  expect(staticUi(transcript)).toMatchSnapshot();

  const { rerender } = renderUi(transcript);
  expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([
    'Could not load older messages.',
    'Bot errorRequest timed out.',
    'The provider is unavailable.',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }));
  expect(loadOlder).toHaveBeenCalledTimes(1);

  rerender(<Transcript view={current} start={50} loadOlder={loadOlder} loadingOlder />);
  const loading = screen.getByRole('button', { name: 'Loading older messages…' });
  expect(loading.hasAttribute('disabled')).toBe(true);
  expect(screen.getAllByRole('status').map((status) => status.textContent)).toContain(
    'Loading older messages…',
  );
  fireEvent.click(loading);
  expect(loadOlder).toHaveBeenCalledTimes(1);
});
