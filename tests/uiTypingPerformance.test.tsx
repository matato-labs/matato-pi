// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import type * as ReactMarkdown from 'react-markdown';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useSession } from '../src/ui/hooks/useSession.ts';
import { Conversation } from '../src/ui/screens/conversation.tsx';
import { sessionView } from './uiFixtures.ts';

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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(useSession).mockReset();
});

it('types 20 edits without rerendering Markdown or writing storage, then persists on unmount', () => {
  vi.useFakeTimers();
  localStorage.clear();
  counts.markdown = 0;
  const view = sessionView({
    messages: Array.from({ length: 100 }, (_, index) => ({
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: `## Reply ${index}\n\n**Details**\n\n\`\`\`ts\nconst n = ${index};\n\`\`\`\n\n| Check | Result |\n| --- | --- |\n| Test | Passed |`,
        },
      ],
    })),
  });
  vi.mocked(useSession).mockReturnValue({
    snapshot: { sequence: 1, view },
    connection: 'live',
    error: '',
    refresh: vi.fn(async () => {}),
    loadOlder: vi.fn(async () => {}),
    loadingOlder: false,
    historyError: '',
  });
  const chat = render(<Conversation id="chat" onMetadata={() => {}} />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  expect(
    screen.getByRole('region', { name: 'Conversation transcript' }).querySelectorAll('table'),
  ).toHaveLength(100);
  expect(counts.markdown).toBeGreaterThanOrEqual(100);
  counts.markdown = 0;
  const write = vi.spyOn(Storage.prototype, 'setItem');
  const remove = vi.spyOn(Storage.prototype, 'removeItem');
  act(() => input.focus());
  const draft = 'abcdefghijklmnopqrst';
  for (let index = 1; index <= draft.length; index++) {
    fireEvent.input(input, { target: { value: draft.slice(0, index) } });
    expect(input.value).toBe(draft.slice(0, index));
    expect(document.activeElement).toBe(input);
  }
  expect(counts.markdown).toBe(0);
  expect(write).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  chat.unmount();
  expect(write).toHaveBeenCalledExactlyOnceWith('pi-draft:chat', draft);
});
