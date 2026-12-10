// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { openConversation, pendingResponse } from '../../support/ui/conversation.tsx';
import { Transcript } from '../../../src/ui/components/transcript.tsx';
import { Conversation } from '../../../src/ui/screens/conversation.tsx';
import { populatedView, snapshot, view } from '../../support/ui/fixtures.ts';
import { renderUi, staticUi } from '../../support/ui/render.tsx';
import { controlSession } from '../../support/ui/socket.ts';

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
    expect(
      Array.from(date.parentElement!.querySelectorAll('time, button'), (action) =>
        action === date ? 'Date' : action.getAttribute('aria-label'),
      ),
    ).toEqual(index === 0 ? ['Date', 'Copy message'] : ['Copy message', 'Listen', 'Date']);
  }
  expect(container.querySelectorAll('button[aria-label="Copy message"]')).toHaveLength(5);
});

it('sends only the selected reply’s prose and file paths for speech and copies the original Markdown', async () => {
  const markdown =
    'Edit `src/ui/App.tsx` and `notes.md`. Read the [rail **guide**](https://example.com/private).\n\n`npm test` `process.env.API_KEY` `console.log`\n\n    indented secret\n\n~~~sh\necho secret\n~~~\n\n<pre><code>markup secret</code></pre><script>hidden secret</script><style>body {}</style>\n\n$ npm run test';
  const fetch = vi.fn(async () =>
    Response.json({ error: 'Configure playback in Settings.' }, { status: 503 }),
  );
  vi.stubGlobal('fetch', fetch);
  observeAudio();
  const clipboard = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText: clipboard } });
  const current = view({
    messages: [
      { role: 'user', content: 'Make the change.' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Private thought' },
          { type: 'text', text: markdown },
        ],
      },
      { role: 'user', content: 'Show the command.' },
      { role: 'assistant', content: '```sh\ncat notes.md\n```' },
      { role: 'user', content: 'Try again.' },
      { role: 'assistant', content: 'Not a completed reply', stopReason: 'aborted' },
    ],
  });
  openConversation(current);
  const listen = screen.getByRole('button', { name: 'Listen' });
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(within(listen.parentElement!).getByRole('button', { name: 'Copy message' }));
  await screen.findByText('Copied');
  expect(clipboard).toHaveBeenCalledWith(markdown);

  fireEvent.click(listen);
  expect((await screen.findByRole('alert')).textContent).toBe('Configure playback in Settings.');
  expect(within(screen.getByRole('log')).queryByRole('alert')).toBeNull();
  expect(fetch).toHaveBeenCalledWith(
    '/api/ui/speech/playback',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ text: 'Edit src/ui/App.tsx and notes.md. Read the rail guide.' }),
    }),
  );
  expect(screen.getByRole('button', { name: 'Listen' })).toBe(listen);
});

function observeAudio() {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = vi.fn(() => 'blob:reply');
      static override revokeObjectURL = revoke;
    },
  );
  return { play, pause, revoke };
}

it('stops previous speech and discards late audio after switching replies or leaving the session', async () => {
  const { play, pause, revoke } = observeAudio();
  const first = pendingResponse();
  const messages = [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: `First reply. ${'More details. '.repeat(30)}` },
    { role: 'user', content: 'Second question' },
    { role: 'assistant', content: 'Second reply' },
  ];
  const { unmount } = renderUi(<Transcript view={view({ messages })} />);
  const [a, b] = screen.getAllByRole('button', { name: 'Listen' });
  fireEvent.click(a!);
  first.request.mockResolvedValueOnce(new Response('second audio'));
  fireEvent.click(b!);
  expect(first.request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
  await act(async () => first.resolve(new Response('stale audio')));
  expect(play).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Stop playback' }));
  expect(pause.mock.contexts).toContain(play.mock.contexts[0]);
  expect(revoke).toHaveBeenCalledWith('blob:reply');
  expect(screen.getAllByRole('button', { name: 'Listen' })).toHaveLength(2);

  const last = pendingResponse();
  last.request.mockResolvedValueOnce(new Response('opening audio'));
  fireEvent.click(a!);
  await waitFor(() => expect(last.request).toHaveBeenCalledTimes(2));
  unmount();
  expect(last.request.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  await act(async () => last.resolve(new Response('prefetched audio from previous session')));
  expect(play).toHaveBeenCalledTimes(2);
});

it('stops speech when the conversation is covered and ignores late audio', async () => {
  const { play, pause, revoke } = observeAudio();
  const { request, resolve } = pendingResponse();
  const sockets = controlSession();
  const conversation = (visible: boolean) => (
    <Conversation id="trip" visible={visible} onMetadata={() => {}} />
  );
  const { rerender } = render(conversation(true), { wrapper: MemoryRouter });
  const current = view({ messages: [{ role: 'assistant', content: 'A reply.' }] });
  act(() => sockets[0]!.emit({ type: 'snapshot', ...snapshot({ view: current }) }));
  fireEvent.click(screen.getByRole('button', { name: 'Listen' }));

  rerender(conversation(false));
  expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await act(async () => resolve(new Response('late audio')));
  expect(play).not.toHaveBeenCalled();

  request.mockResolvedValueOnce(new Response('new audio'));
  rerender(conversation(true));
  fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
  await waitFor(() => expect(play).toHaveBeenCalledOnce());
  rerender(conversation(false));
  expect(pause.mock.contexts).toContain(play.mock.contexts[0]);
  expect(revoke).toHaveBeenCalledWith('blob:reply');
  expect(sockets).toHaveLength(1);
});

it('plays the opening sentence first and prepares only the next segment during playback', async () => {
  const { play } = observeAudio();
  const { request, resolve } = pendingResponse();
  request.mockResolvedValueOnce(new Response('opening audio'));
  const first = 'Start here.';
  const middle = `Next step. ${'😀'.repeat(495)}.`;
  const last = 'Last sentence.';
  const content = `${first} ${middle} ${last}`;
  renderUi(<Transcript view={view({ messages: [{ role: 'assistant', content }] })} />);
  fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
  await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
  expect(request.mock.calls.map(([, options]) => options?.body)).toEqual([
    JSON.stringify({ text: first }),
    JSON.stringify({ text: middle }),
  ]);
  const audio = play.mock.contexts[0] as HTMLAudioElement;
  await act(async () => resolve(new Response('middle audio')));
  expect(play).toHaveBeenCalledTimes(1);

  const lastAudio = pendingResponse();
  fireEvent.ended(audio);
  await waitFor(() => expect(play).toHaveBeenCalledTimes(2));
  expect(lastAudio.request.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ text: last }));
  await act(async () => fireEvent.ended(audio));
  expect(play).toHaveBeenCalledTimes(2);
  await act(async () => lastAudio.resolve(new Response('last audio')));
  expect(play).toHaveBeenCalledTimes(3);
  fireEvent.ended(audio);
  await screen.findByRole('button', { name: 'Listen' });
});

it('plays an oversized Unicode word without exceeding the speech byte limit or dropping text', async () => {
  const { play } = observeAudio();
  const request = vi.fn<typeof fetch>(async () => new Response('audio'));
  vi.stubGlobal('fetch', request);
  const word = '😀'.repeat(501);
  const content = `Start here. ${word}`;
  renderUi(<Transcript view={view({ messages: [{ role: 'assistant', content }] })} />);

  fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const audio = play.mock.contexts[0] as HTMLAudioElement;
  expect(request.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ text: '😀'.repeat(500) }));
  fireEvent.ended(audio);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(request.mock.calls[2]?.[1]?.body).toBe(JSON.stringify({ text: '😀' }));
  fireEvent.ended(audio);
  await waitFor(() => expect(play).toHaveBeenCalledTimes(3));
  fireEvent.ended(audio);
  await screen.findByRole('button', { name: 'Listen' });
});

it('reports a failed prefetch only after the current segment ends', async () => {
  const { play, pause } = observeAudio();
  const { request, resolve } = pendingResponse();
  request.mockResolvedValueOnce(new Response('opening audio'));
  const content = `Start here. ${'More details. '.repeat(30)}`;
  openConversation(view({ messages: [{ role: 'assistant', content }] }));

  fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  await act(async () => {
    resolve(Response.json({ error: 'Playback unavailable.' }, { status: 503 }));
  });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(pause).not.toHaveBeenCalled();

  fireEvent.ended(play.mock.contexts[0] as HTMLAudioElement);
  expect((await screen.findByRole('alert')).textContent).toBe('Playback unavailable.');
  expect(screen.getByRole('link', { name: 'Open speech settings' })).toBeDefined();
  expect(screen.getByRole('button', { name: 'Listen' })).toBeDefined();
  expect(play).toHaveBeenCalledOnce();
});

it('cancels the prefetch as soon as the current audio fails', async () => {
  const { play } = observeAudio();
  const { request, resolve } = pendingResponse();
  request.mockResolvedValueOnce(new Response('opening audio'));
  const content = `Start here. ${'More details. '.repeat(30)}`;
  openConversation(view({ messages: [{ role: 'assistant', content }] }));

  fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const signal = request.mock.calls[1]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  act(() => {
    fireEvent.error(play.mock.contexts[0] as HTMLAudioElement);
    expect(signal?.aborted).toBe(true);
  });

  await act(async () => resolve(new Response('late audio')));
  expect(screen.getByRole('button', { name: 'Listen' })).toBeDefined();
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(play).toHaveBeenCalledOnce();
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
  expect(staticUi(<Transcript view={current} avatarRef="image:9:rose" />)).toMatchSnapshot();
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

it('can hide and show avatar animation without removing the working status', () => {
  const working = view({
    status: 'working',
    messages: [{ role: 'user', content: 'Check travel alerts.' }],
  });
  const avatarRef = 'image:9:rose';
  const { container, rerender } = render(<Transcript view={working} avatarRef={avatarRef} />);
  const avatarSrc = () => container.querySelector('picture img')?.getAttribute('src');

  expect(avatarSrc()).toBe('/avatars/working/9.gif');
  expect(
    container
      .querySelector('source[media="(prefers-reduced-motion: reduce)"]')
      ?.getAttribute('srcset'),
  ).toBe('/avatars/9.webp');

  fireEvent.click(screen.getByRole('button', { name: 'Hide avatar animation' }));

  expect(avatarSrc()).toBe('/avatars/9.webp');
  expect(screen.getByText('Working')).toBeTruthy();

  rerender(<Transcript view={view()} avatarRef={avatarRef} />);
  rerender(<Transcript view={working} avatarRef={avatarRef} />);

  expect(avatarSrc()).toBe('/avatars/9.webp');

  fireEvent.click(screen.getByRole('button', { name: 'Show avatar animation' }));

  expect(avatarSrc()).toBe('/avatars/working/9.gif');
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
  expect(within(screen.getByRole('log')).getByText('Request timed out.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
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
