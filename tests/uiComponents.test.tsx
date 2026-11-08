// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { AgentDialog, Composer } from '../src/ui/components/composer.tsx';
import { Transcript } from '../src/ui/components/transcript.tsx';
import { CopyButton } from '../src/ui/components/common.tsx';
import { sessionView } from './uiFixtures.ts';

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

it('renders safe Markdown and code copy without completed thinking or tool calls', async () => {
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
  const { container } = render(<Transcript view={view} />);

  expect(screen.getByRole('heading', { name: 'Done' })).toBeTruthy();
  expect(container.querySelector('script')).toBeNull();
  expect(screen.getByText('bad').getAttribute('href')).not.toContain('javascript:');

  fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('const value = 1\n'));

  expect(screen.queryByText('Plan')).toBeNull();
  expect(screen.queryByText('Checked')).toBeNull();
  expect(screen.queryByText('bash')).toBeNull();
  expect(screen.queryByRole('status', { name: 'Bot is working' })).toBeNull();

  fireEvent.click(screen.getAllByRole('button', { name: 'Copy message' })[0]!);
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('Inspect code'));
});

it('hides host context from rendered and copied user messages without changing stored content', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  const content = '[MATATO_PI_HOST_CONTEXT]\n{"origin":"web"}\n[/MATATO_PI_HOST_CONTEXT]\n\nHello';
  const view = sessionView({ messages: [{ role: 'user', content }] });

  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

  const { container } = render(<Transcript view={view} />);

  expect(screen.getByText('Hello')).toBeTruthy();
  expect(container.textContent).not.toContain('MATATO_PI_HOST_CONTEXT');
  fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('Hello'));
  expect(view.messages[0]?.content).toBe(content);
});

it('replaces the latest thinking and dots with the final answer', () => {
  const view = sessionView({
    status: 'working',
    messages: [
      { role: 'user', content: 'Inspect code' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'Old thinking' }] },
    ],
    partial: { blocks: { '0': { type: 'thinking', content: 'Latest thinking' } } },
  });
  const { container, rerender } = render(<Transcript view={view} />);

  expect(screen.getByText('Latest thinking')).toBeTruthy();
  expect(screen.queryByText('Old thinking')).toBeNull();
  expect(screen.getByRole('status', { name: 'Bot is working' })).toBeTruthy();
  expect(screen.getByRole('status', { name: 'Bot is working' }).querySelector('svg')).toBeNull();
  expect(container.querySelector('#messages details')).toBeNull();

  rerender(
    <Transcript
      view={{
        ...view,
        status: 'settled',
        partial: undefined,
        messages: [...view.messages, { role: 'assistant', content: 'Final answer' }],
      }}
    />,
  );

  expect(screen.getByText('Final answer')).toBeTruthy();
  expect(screen.queryByText('Latest thinking')).toBeNull();
  expect(screen.queryByText('Old thinking')).toBeNull();
  expect(screen.queryByRole('status', { name: 'Bot is working' })).toBeNull();
});

it.each(['aborted', 'error'] as const)('removes the work indicator after %s', (stopReason) => {
  const { rerender } = render(
    <Transcript
      view={sessionView({
        status: 'working',
        messages: [{ role: 'user', content: 'Run' }],
      })}
    />,
  );

  expect(screen.getByRole('status', { name: 'Bot is working' })).toBeTruthy();

  rerender(
    <Transcript
      view={sessionView({
        status: 'settled',
        messages: [
          { role: 'user', content: 'Run' },
          {
            role: 'assistant',
            content: [{ type: 'thinking', thinking: 'Interrupted' }],
            stopReason,
            errorMessage: stopReason === 'error' ? 'Failed' : undefined,
          },
        ],
      })}
    />,
  );

  expect(screen.queryByRole('status', { name: 'Bot is working' })).toBeNull();
  expect(screen.queryByText('Interrupted')).toBeNull();
  if (stopReason === 'error') expect(screen.getByRole('alert').textContent).toContain('Failed');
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

    fireEvent.click(
      screen.getByRole('button', { name: method === 'select' ? 'Cancel' : 'Decline' }),
    );

    expect(respond).toHaveBeenLastCalledWith(
      method === 'select'
        ? { type: 'extension_ui_response', id: 'request', cancelled: true }
        : { type: 'extension_ui_response', id: 'request', confirmed: false },
    );
  },
);

it.each([
  { status: 'settled', draft: '', label: 'Send', disabled: true },
  { status: 'settled', draft: 'Hello', label: 'Send', disabled: false },
  { status: 'stopped', draft: 'Hello', label: 'Send', disabled: false },
  { status: 'working', draft: '', label: 'Stop', disabled: false },
  { status: 'working', draft: '   ', label: 'Stop', disabled: false },
  { status: 'working', draft: 'Next task', label: 'Queue follow-up', disabled: false },
  { status: 'waiting_for_input', draft: '', label: 'Stop', disabled: false },
  { status: 'retrying', draft: 'Next task', label: 'Queue follow-up', disabled: false },
  { status: 'compacting', draft: '', label: 'Stop', disabled: false },
] as const)(
  'shows $label for $status with draft "$draft"',
  ({ status, draft, label, disabled }) => {
    const send = vi.fn();
    const stop = vi.fn();

    render(
      <Composer
        view={sessionView({ status })}
        draft={draft}
        setDraft={vi.fn()}
        pending={false}
        send={send}
        stop={stop}
        abort={vi.fn()}
        removeQueued={vi.fn().mockResolvedValue(true)}
      />,
    );

    const button = screen.getByRole('button', { name: label }) as HTMLButtonElement;

    expect(screen.getAllByRole('button')).toHaveLength(label === 'Queue follow-up' ? 2 : 1);
    if (label === 'Queue follow-up') {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
      expect(stop).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();
    }
    expect(button.disabled).toBe(disabled);
    expect(button.querySelector('svg')).not.toBeNull();
    fireEvent.click(button);

    expect(send).toHaveBeenCalledTimes(!disabled && label !== 'Stop' ? 1 : 0);
    expect(stop).toHaveBeenCalledTimes(label === 'Stop' || label === 'Queue follow-up' ? 1 : 0);
  },
);

it.each(['', 'Next task'])(
  'disables the action during a pending request with draft "%s"',
  (draft) => {
    const send = vi.fn();
    const stop = vi.fn();

    render(
      <Composer
        view={sessionView({ status: 'working' })}
        draft={draft}
        setDraft={vi.fn()}
        pending
        send={send}
        stop={stop}
        abort={vi.fn()}
        removeQueued={vi.fn().mockResolvedValue(true)}
      />,
    );

    const buttons = screen.getAllByRole('button') as Array<HTMLButtonElement>;

    expect(buttons).toHaveLength(draft ? 2 : 1);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('aria-busy')).toBe('true');
      fireEvent.click(button);
    }
    expect(send).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  },
);

it('uses bot configuration instead of composer selectors and distinguishes stop from abort', () => {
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
      removeQueued={vi.fn().mockResolvedValue(true)}
    />,
  );
  expect(screen.queryByRole('combobox', { name: 'Model' })).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Thinking level' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));

  expect(stop).toHaveBeenCalledOnce();
  expect(abort).not.toHaveBeenCalled();

  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Escape' });

  expect(abort).toHaveBeenCalledOnce();
});
