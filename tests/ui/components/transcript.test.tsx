// @vitest-environment jsdom
import { expect, it } from 'vitest';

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

it('shows local message dates before Copy for user and agent replies', () => {
  const timestamp = new Date(2026, 0, 5, 9, 7).getTime();
  const { container } = renderUi(
    <Transcript
      view={view({
        messages: [
          { role: 'user', content: 'Hello', timestamp },
          { role: 'assistant', content: [{ type: 'text', text: 'Hi' }], timestamp },
          { role: 'user', content: 'No date' },
          { role: 'assistant', content: 'String reply', timestamp },
        ],
      })}
    />,
  );
  const dates = container.querySelectorAll('time');
  expect(dates).toHaveLength(3);
  for (const date of dates) {
    expect(date.textContent).toBe('05-01 09:07');
    expect(date.getAttribute('datetime')).toBe(new Date(timestamp).toISOString());
    expect(date.nextElementSibling?.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Copy message',
    );
  }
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

it('renders message and session errors with older-history failure', () => {
  const current = view({
    status: 'failed',
    error: 'The provider is unavailable.',
    messages: [
      { role: 'user', content: 'Check travel alerts.' },
      { role: 'assistant', stopReason: 'error', errorMessage: 'Request timed out.' },
    ],
  });
  expect(
    staticUi(
      <Transcript
        view={current}
        start={50}
        loadOlder={async () => {}}
        historyError="Could not load older messages."
      />,
    ),
  ).toMatchSnapshot();
});
