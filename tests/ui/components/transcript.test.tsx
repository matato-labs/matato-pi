// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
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
      {
        type: 'text',
        text: 'Plan a weekend in [Berlin](https://example.com/berlin) with `train` travel.\n\n> Read the [rail guide](https://example.com/rail) with `quoted code`.\n\n```sh\necho itinerary\n```',
      },
      { type: 'image', data: 'dHJpcA==', mimeType: 'image/png' },
    ],
  };
  current.messages.push({ role: 'assistant', content: '\n\n```sh\necho Berlin\n```' });
  expect(staticUi(<Transcript view={current} />)).toMatchSnapshot();

  const { getByRole, getByText } = renderUi(<Transcript view={current} />);
  const link = getByRole('link', { name: 'Berlin' });
  const article = link.closest('article');
  const markdown = article?.firstElementChild;

  expect(link.getAttribute('href')).toBe('https://example.com/berlin');
  expect(article?.classList.contains('bg-primary')).toBe(true);
  expect(article?.classList.contains('[&_a]:text-inherit!')).toBe(true);
  expect(markdown?.classList.contains('[&_a]:underline')).toBe(true);
  expect(markdown?.classList.contains('[&_code]:text-base-content')).toBe(true);
  expect(markdown?.classList.contains('[&_:not(pre)>code]:bg-base-200')).toBe(true);
  expect(markdown?.classList.contains('[&_pre]:bg-base-200')).toBe(true);
  expect(getByRole('link', { name: 'rail guide' }).closest('blockquote')).not.toBeNull();
  expect(getByText('quoted code').closest('blockquote')).not.toBeNull();
  expect(getByText('train').tagName).toBe('CODE');
  expect(getByText('echo itinerary').closest('pre')).not.toBeNull();
});

it('renders safe HTML but removes executable markup and unsafe links', () => {
  const { container, getByText } = renderUi(
    <Transcript
      view={view({
        messages: [
          {
            role: 'assistant',
            content:
              '<p>HTML <strong>works</strong> with <em>formatting</em>.</p>\n\n<details><summary>More information</summary>Details here</details>\n\n<script>alert(1)</script><style>body { display: none }</style><iframe src="https://example.com"></iframe><img src="x" onerror="alert(1)"><a href="javascript:alert(1)" onclick="alert(1)">Unsafe link</a>\n\n[Safe link](https://example.com)\n\n<p id="sentinelClobber">Clobber label</p><form name="sentinelForm"><input name="attributes"></form><svg onload="alert(1)"><a xlink:href="javascript:alert(1)">SVG link</a></svg><a href="&#x6a;avascript:alert(1)">Encoded unsafe link</a>',
          },
        ],
      })}
    />,
  );

  expect(getByText('works').tagName).toBe('STRONG');
  expect(getByText('formatting').tagName).toBe('EM');
  expect(getByText('More information').tagName).toBe('SUMMARY');
  expect(container.querySelector('script, style, iframe, [onerror], [onclick]')).toBeNull();
  expect(getByText('Unsafe link').getAttribute('href')).toBeNull();
  expect(getByText('Safe link').getAttribute('href')).toBe('https://example.com');
  expect(getByText('Safe link').getAttribute('rel')).toBe('noopener noreferrer');
  expect(
    getByText('Safe link')
      .closest('article')
      ?.firstElementChild?.classList.contains('[&_a]:text-secondary'),
  ).toBe(true);
  expect(getByText('Encoded unsafe link').getAttribute('href')).toBeNull();
  expect(getByText('Clobber label').id).toBe('user-content-sentinelClobber');
  expect(container.querySelector('form, [name="attributes"], a[xlink\\:href]')).toBeNull();
  expect(Reflect.get(window, 'sentinelClobber')).toBeUndefined();
});

it('keeps HTML inside fenced code as text', () => {
  const { container, getByText } = renderUi(
    <Transcript
      view={view({
        messages: [{ role: 'assistant', content: '```html\n<strong>Source only</strong>\n```' }],
      })}
    />,
  );

  expect(getByText('<strong>Source only</strong>').tagName).toBe('CODE');
  expect(container.querySelector('strong')).toBeNull();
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

it('adds accessible working text to the existing transcript log until the turn ends', () => {
  const idle = view({ messages: [{ role: 'user', content: 'Check travel alerts.' }] });
  const { rerender } = render(<Transcript view={idle} />);
  const log = screen.getByRole('log');

  expect(within(log).queryByText('Working')).toBeNull();

  rerender(<Transcript view={{ ...idle, status: 'working' }} />);

  expect(screen.getByRole('log')).toBe(log);
  expect(within(log).getByText('Working').closest('[aria-hidden="true"]')).toBeNull();

  rerender(<Transcript view={idle} />);

  expect(within(log).queryByText('Working')).toBeNull();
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
