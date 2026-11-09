// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AgentDialog, Composer } from '../src/ui/components/composer.tsx';
import { sessionView } from './uiFixtures.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the draft editable and prevents form submission while a request is pending', () => {
  const send = vi.fn();
  const setDraft = vi.fn();
  render(
    <Composer
      view={sessionView({ status: 'working' })}
      draft="Follow up"
      setDraft={setDraft}
      pending
      send={send}
      stop={vi.fn()}
      abort={vi.fn()}
      removeQueued={vi.fn().mockResolvedValue(true)}
    />,
  );
  const input = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'Edited' } });
  fireEvent.submit(input.closest('form')!);
  expect(setDraft).toHaveBeenCalledWith('Edited');
  expect(send).not.toHaveBeenCalled();
  expect(input.className).toContain('w-full');
});

it('identifies the separate response flow and guards pending response submission', async () => {
  const respond = vi.fn();
  render(
    <AgentDialog
      dialog={{ id: 'request', method: 'input', title: 'Question' }}
      pending
      respond={respond}
    />,
  );
  expect(screen.getByRole('status').textContent).toContain('Sending response');
  expect(
    (screen.getByRole('button', { name: 'Send response' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  const response = screen.getByRole('textbox', { name: 'Your response' }) as HTMLTextAreaElement;
  expect(response.disabled).toBe(true);
  await userEvent.type(response, 'Do not discard newer input');
  expect(response.value).toBe('');
  fireEvent.submit(response.closest('form')!);
  expect(respond).not.toHaveBeenCalled();
});

it('grows and shrinks the composer with its scroll height when native sizing is unavailable', () => {
  vi.stubGlobal('CSS', { supports: vi.fn(() => false) });
  let height = 40;
  const scrollHeight = vi
    .spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get')
    .mockImplementation(function (this: HTMLTextAreaElement) {
      expect(this.style.height).toBe('auto');
      return height;
    });
  const props = {
    view: sessionView({ status: 'settled' }),
    setDraft: vi.fn(),
    pending: false,
    send: vi.fn(),
    stop: vi.fn(),
    abort: vi.fn(),
    removeQueued: vi.fn().mockResolvedValue(true),
  };
  const { rerender } = render(<Composer {...props} draft="Short" />);
  const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
  expect(input.style.height).toBe('40px');
  height = 120;
  rerender(<Composer {...props} draft={'Long\nmessage'} />);
  expect(input.style.height).toBe('120px');
  height = 40;
  rerender(<Composer {...props} draft="Short" />);
  expect(input.style.height).toBe('40px');
  scrollHeight.mockRestore();
});

it('uses native field sizing without reading scrollHeight on mount or draft changes', () => {
  const supports = vi.fn(() => true);
  vi.stubGlobal('CSS', { supports });
  const scrollHeight = vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get');
  const props = {
    view: sessionView({ status: 'settled' }),
    setDraft: vi.fn(),
    pending: false,
    send: vi.fn(),
    stop: vi.fn(),
    abort: vi.fn(),
    removeQueued: vi.fn().mockResolvedValue(true),
  };
  const { rerender } = render(<Composer {...props} draft="Short" />);
  const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
  expect(input.className).toContain('[field-sizing:content]');
  for (const draft of ['Long\nmessage\n🧪', 'Short', '']) {
    rerender(<Composer {...props} draft={draft} />);
    expect(input.value).toBe(draft);
    expect(input.style.height).toBe('');
  }
  expect(supports).toHaveBeenCalledWith('field-sizing', 'content');
  expect(scrollHeight).not.toHaveBeenCalled();
});

it('restores focus after a pending response removes the focused control', () => {
  const outside = document.createElement('button');
  document.body.append(outside);
  outside.focus();
  const dialog = { id: 'request', method: 'confirm' as const, title: 'Question' };
  const { rerender, unmount } = render(
    <AgentDialog dialog={dialog} pending={false} respond={vi.fn()} />,
  );
  const confirm = screen.getByRole('button', { name: 'Confirm' });
  confirm.focus();
  rerender(<AgentDialog dialog={dialog} pending respond={vi.fn()} />);
  confirm.blur();
  unmount();
  expect(document.activeElement).toBe(outside);
  outside.remove();
});
