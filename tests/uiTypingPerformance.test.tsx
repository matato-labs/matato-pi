// @vitest-environment jsdom
// Run: npm test -- tests/uiTypingPerformance.test.tsx --disableConsoleIntercept --reporter=verbose
import { performance } from 'node:perf_hooks';

import { type ComponentProps } from 'react';
import type * as ReactMarkdown from 'react-markdown';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import type { Message } from '../src/ui/apiTypes.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { Conversation } from '../src/ui/screens/conversation.tsx';
import { session, sessionView } from './uiFixtures.ts';

const counts = vi.hoisted(() => ({ markdown: 0 }));

vi.mock('../src/ui/hooks/useSession.ts', () => ({ useSession: vi.fn() }));

vi.mock('react-markdown', async (importOriginal) => {
  const original = await importOriginal<typeof ReactMarkdown>();
  const Markdown = original.default;

  return {
    ...original,
    default: (props: ComponentProps<typeof Markdown>) => {
      counts.markdown++;

      return <Markdown {...props} />;
    },
  };
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.mocked(useSession).mockReset();
});

function history(): Array<Message> {
  return Array.from({ length: 100 }, (_, index) =>
    index % 2 === 0
      ? { role: 'user', content: `Review module ${index / 2}. Include tests and risks.` }
      : {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: [
                `## Review ${Math.floor(index / 2)}`,
                'The **implementation** preserves state. See [details](https://example.com).',
                '- Validate input\n- Keep existing error handling',
                '```ts\nconst result = input.trim();\n```',
                '| Check | Result |\n| --- | --- |\n| Validation | Passed |',
              ].join('\n\n'),
            },
          ],
        },
  );
}

function durationSummary(samples: Array<number>) {
  const sorted = [...samples].sort((left, right) => left - right);
  const round = (value: number) => Number(value.toFixed(3));

  return {
    samples: samples.map(round),
    min: round(sorted[0]!),
    median: round((sorted[9]! + sorted[10]!) / 2),
    p95: round(sorted[Math.ceil(sorted.length * 0.95) - 1]!),
    max: round(sorted.at(-1)!),
    total: round(samples.reduce((sum, value) => sum + value, 0)),
  };
}

test('reports Conversation typing work for 20 focused edits with 100 real Markdown messages', async () => {
  localStorage.clear();
  counts.markdown = 0;

  const view = sessionView({ status: 'settled', messages: history() });
  const stableSession: ReturnType<typeof useSession> = {
    snapshot: { sequence: 1, metadata: session, view },
    connection: 'live',
    error: '',
    refresh: vi.fn(async () => {}),
  };

  vi.mocked(useSession).mockReturnValue(stableSession);

  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  const removeItem = vi.spyOn(Storage.prototype, 'removeItem');
  const onMetadata = vi.fn();

  render(<Conversation id="chat" onMetadata={onMetadata} />);

  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  const transcript = screen.getByRole('region', { name: 'Conversation transcript' });

  expect(transcript.querySelectorAll('article')).toHaveLength(100);
  expect(transcript.querySelectorAll('pre')).toHaveLength(50);
  expect(transcript.querySelectorAll('table')).toHaveLength(50);
  expect(counts.markdown).toBeGreaterThanOrEqual(100);

  act(() => input.focus());
  expect(document.activeElement).toBe(input);

  const mountMarkdownRenders = counts.markdown;
  counts.markdown = 0;
  setItem.mockClear();
  removeItem.mockClear();

  const samples: Array<number> = [];
  const rendersPerEdit: Array<number> = [];
  const draft = 'abcdefghijklmnopqrst';

  // Separate events flush React independently; one enclosing act would hide typing work.
  for (let index = 1; index <= draft.length; index++) {
    const before = counts.markdown;
    const start = performance.now();

    fireEvent.input(input, { target: { value: draft.slice(0, index) } });
    samples.push(performance.now() - start);
    rendersPerEdit.push(counts.markdown - before);
    expect(input.value).toBe(draft.slice(0, index));
    expect(document.activeElement).toBe(input);
  }

  const immediateStorageWrites = setItem.mock.calls.length + removeItem.mock.calls.length;
  const typingMarkdownRenders = counts.markdown;

  expect(typingMarkdownRenders).toBe(0);
  expect(immediateStorageWrites).toBe(0);

  // Unmount also makes this usable when persistence moves off the input event path.
  cleanup();
  await act(async () => {});

  expect(localStorage.getItem('pi-draft:chat')).toBe(draft);
  expect(setItem).toHaveBeenCalledTimes(1);
  expect(stableSession.snapshot?.view).toBe(view);

  console.info(
    'Conversation typing performance',
    JSON.stringify({
      environment:
        'jsdom; real Conversation, Transcript, react-markdown and remark-gfm; no StrictMode',
      measurement:
        'performance.now around each focused fireEvent.input including synchronous React flush; not browser paint latency',
      messages: view.messages.length,
      edits: samples.length,
      mountMarkdownRenders,
      typingMarkdownRenders,
      rendersPerEdit,
      immediateStorageWrites,
      storageWritesThroughUnmount: setItem.mock.calls.length + removeItem.mock.calls.length,
      durationMs: durationSummary(samples),
    }),
  );
});
