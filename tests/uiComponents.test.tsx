// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { AgentDialog, Composer } from '../src/ui/components/composer.js';
import { Transcript } from '../src/ui/components/transcript.js';
import { CopyButton } from '../src/ui/components/common.js';
import { sessionView } from './uiFixtures.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('reports clipboard unavailability without throwing or claiming success', async () => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  render(<CopyButton text="Copy me" />);
  fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
  await screen.findByText('Could not copy. Select and copy the text.');
});

it('renders safe Markdown, code copy and persistent work/tool disclosures', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();

  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

  const view = sessionView({
    messages: [
      { role: 'user', content: 'Inspect code' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Plan' },
          { type: 'toolCall', id: 'tool' },
          { type: 'text', text: 'Checked' },
        ],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: '## Done\n\n```ts\nconst value = 1\n```\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))',
          },
        ],
      },
    ],
    tools: {
      tool: {
        id: 'tool',
        name: 'bash',
        args: 'pwd',
        result: { content: [{ type: 'text', text: '/repo' }] },
        error: false,
        status: 'done',
      },
    },
  });
  const { container, rerender } = render(<Transcript view={view} />);

  expect(screen.getByRole('heading', { name: 'Done' })).toBeTruthy();
  expect(container.querySelector('script')).toBeNull();
  expect(screen.getByText('bad').getAttribute('href')).not.toContain('javascript:');

  fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('const value = 1\n'));

  const work = container.querySelector<HTMLDetailsElement>('#work-message-0')!;

  work.open = true;

  const tool = container.querySelector<HTMLDetailsElement>('#message-1-1')!;

  tool.open = true;
  rerender(<Transcript view={{ ...view, last_run_duration: 1200 }} />);

  expect(work.open).toBe(true);
  expect(tool.open).toBe(true);
  expect(tool.textContent).toContain('pwd\n\n/repo');

  fireEvent.click(screen.getAllByRole('button', { name: 'Copy message' })[0]!);
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('Inspect code'));
});

it.each(['select', 'confirm'] as const)(
  'responds and cancels %s dialogs with the exact RPC payload',
  (method) => {
    const respond = vi.fn();

    render(
      <AgentDialog
        dialog={{ id: 'request', method, title: 'Permission', options: ['Allow once'] }}
        pending={false}
        respond={respond}
      />,
    );

    const answer = method === 'select' ? 'Allow once' : 'Confirm';

    fireEvent.click(screen.getByRole('button', { name: answer }));

    expect(respond).toHaveBeenLastCalledWith(
      method === 'select'
        ? { type: 'extension_ui_response', id: 'request', value: 'Allow once' }
        : { type: 'extension_ui_response', id: 'request', confirmed: true },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(respond).toHaveBeenLastCalledWith(
      method === 'select'
        ? { type: 'extension_ui_response', id: 'request', cancelled: true }
        : { type: 'extension_ui_response', id: 'request', confirmed: false },
    );
  },
);

it('routes model changes without losing slashes in model IDs and distinguishes stop from abort', () => {
  const setModel = vi.fn();
  const stop = vi.fn();
  const abort = vi.fn();

  render(
    <Composer
      view={sessionView({ status: 'working', model: { provider: 'local', id: 'old' } })}
      draft=""
      setDraft={vi.fn()}
      pending={false}
      send={vi.fn()}
      stop={stop}
      abort={abort}
      models={[{ provider: 'local', id: 'namespace/model' }]}
      levels={['off']}
      setModel={setModel}
      setThinking={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), {
    target: { value: 'local/namespace/model' },
  });

  expect(setModel).toHaveBeenCalledWith('local/namespace/model');

  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));

  expect(stop).toHaveBeenCalledOnce();
  expect(abort).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Abort and restore queue' }));

  expect(abort).toHaveBeenCalledOnce();
});
