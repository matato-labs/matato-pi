// @vitest-environment jsdom
import { StrictMode, type ComponentProps } from 'react';
import type * as ReactMarkdown from 'react-markdown';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
import { draftFields, useFormDraft, type DraftValue } from '../src/ui/hooks/useFormDraft.ts';
import { Conversation } from '../src/ui/screens/conversation.tsx';
import { agent, mockWorkspace, sessionView, TestSocket } from './uiFixtures.ts';

const renders = vi.hoisted(() => ({ markdown: 0 }));

vi.mock('react-markdown', async (importOriginal) => {
  const original = await importOriginal<typeof ReactMarkdown>();
  const Markdown = original.default;

  return {
    ...original,
    default: (props: ComponentProps<typeof Markdown>) => {
      renders.markdown++;
      return <Markdown {...props} />;
    },
  };
});

const exactDraft = '  日本語 🧑🏽‍💻 e\u0301 العربية\n\nsecond\tline\n尾\n  ';
const onMetadata = vi.fn();
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
const edit = (value: string) => fireEvent.change(input(), { target: { value } });
const pagehide = () => act(() => window.dispatchEvent(new Event('pagehide')));

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function mount(strict = false) {
  const conversation = (id: string) => <Conversation key={id} id={id} onMetadata={onMetadata} />;
  const tree = (id: string) =>
    strict ? <StrictMode>{conversation(id)}</StrictMode> : conversation(id);
  const rendered = render(tree('chat'));
  await act(async () => {});
  expect(input().value).toBe(localStorage.getItem('pi-draft:chat') ?? '');
  return {
    ...rendered,
    switchTo: async (id: string) => {
      rendered.rerender(tree(id));
      await act(async () => {});
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  mockWorkspace();
  renders.markdown = 0;
  onMetadata.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('flushes every Unicode and newline character on a fast keyed chat switch and return', async () => {
  const chat = await mount();
  const write = vi.spyOn(Storage.prototype, 'setItem');
  edit(exactDraft);
  expect(input().value).toBe(exactDraft);
  expect(write).not.toHaveBeenCalled();
  await chat.switchTo('other');
  expect(localStorage.getItem('pi-draft:chat')).toBe(exactDraft);
  expect(input().value).toBe('');
  edit('Other chat\n別');
  await chat.switchTo('chat');
  expect(input().value).toBe(exactDraft);
  expect(localStorage.getItem('pi-draft:other')).toBe('Other chat\n別');
  act(() => vi.advanceTimersByTime(1000));
  expect(write).toHaveBeenCalledTimes(2);
});

it.each(['pagehide', 'hidden', 'unmount'])(
  'recovers the exact draft after %s before debounce and remount',
  async (event) => {
    const chat = await mount();
    const write = vi.spyOn(Storage.prototype, 'setItem');
    edit(exactDraft);
    expect(write).not.toHaveBeenCalled();
    if (event === 'pagehide') pagehide();
    if (event === 'hidden') {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      act(() => document.dispatchEvent(new Event('visibilitychange')));
    }
    chat.unmount();
    expect(localStorage.getItem('pi-draft:chat')).toBe(exactDraft);
    await mount();
    expect(input().value).toBe(exactDraft);
    act(() => vi.advanceTimersByTime(1000));
    expect(write).toHaveBeenCalledExactlyOnceWith('pi-draft:chat', exactDraft);
  },
);

it('debounces edits without rerendering transcript Markdown', async () => {
  await mount();
  const initialRenders = renders.markdown;
  const write = vi.spyOn(Storage.prototype, 'setItem');
  for (const value of ['日', '日本', exactDraft]) {
    edit(value);
    act(() => vi.advanceTimersByTime(200));
    expect(write).not.toHaveBeenCalled();
  }
  expect(renders.markdown).toBe(initialRenders);
  act(() => vi.advanceTimersByTime(49));
  expect(write).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(write).toHaveBeenCalledExactlyOnceWith('pi-draft:chat', exactDraft);
});

it.each(['Newer\n🧪\n ', ''])(
  'keeps newer edits %j when a pending send succeeds',
  async (newer) => {
    const command = deferred();
    vi.mocked(api.command).mockReturnValueOnce(command.promise);
    await mount();
    edit(exactDraft);
    fireEvent.submit(input().closest('form')!);
    expect(api.command).toHaveBeenCalledWith('chat', {
      type: 'prompt',
      message: exactDraft.trim(),
    });
    edit(newer);
    expect(input().disabled).toBe(false);
    await act(async () => command.resolve());
    expect(input().value).toBe(newer);
    pagehide();
    expect(localStorage.getItem('pi-draft:chat')).toBe(newer || null);
  },
);

it('successful send cancels the unsaved stale write through pagehide, timers and remount', async () => {
  const command = deferred();
  vi.mocked(api.command).mockReturnValueOnce(command.promise);
  const chat = await mount();
  const write = vi.spyOn(Storage.prototype, 'setItem');
  edit(exactDraft);
  fireEvent.submit(input().closest('form')!);
  await act(async () => command.resolve());
  expect(input().value).toBe('');
  pagehide();
  act(() => vi.advanceTimersByTime(1000));
  chat.unmount();
  expect(write).not.toHaveBeenCalled();
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  await mount();
  expect(input().value).toBe('');
});

it.each([0, 250])(
  'old pending send cannot erase a newer draft after switch-return with %i ms idle',
  async (delay) => {
    const command = deferred();
    vi.mocked(api.command).mockReturnValueOnce(command.promise);
    const chat = await mount();
    edit(exactDraft);
    fireEvent.submit(input().closest('form')!);
    await chat.switchTo('other');
    edit('Other pending draft');
    await chat.switchTo('chat');
    expect(input().value).toBe(exactDraft);
    edit('Returned edit\n🧪');
    act(() => vi.advanceTimersByTime(delay));
    await act(async () => command.resolve());
    expect(input().value).toBe('Returned edit\n🧪');
    pagehide();
    expect(localStorage.getItem('pi-draft:chat')).toBe('Returned edit\n🧪');
    expect(localStorage.getItem('pi-draft:other')).toBe('Other pending draft');
    chat.unmount();
    await mount();
    expect(input().value).toBe('Returned edit\n🧪');
  },
);

it('clears the original saved draft when a send completes while another chat is open', async () => {
  const command = deferred();
  vi.mocked(api.command).mockReturnValueOnce(command.promise);
  const chat = await mount();
  edit(exactDraft);
  fireEvent.submit(input().closest('form')!);
  await chat.switchTo('other');
  edit('Leave this alone');
  await act(async () => command.resolve());
  expect(input().value).toBe('Leave this alone');
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  await chat.switchTo('chat');
  expect(input().value).toBe('');
  expect(localStorage.getItem('pi-draft:other')).toBe('Leave this alone');
});

it('does not resurrect an unflushed conversation draft after deleting its bot', async () => {
  vi.spyOn(api, 'deleteAgent').mockImplementation(async () => {
    vi.mocked(api.agents).mockResolvedValue({ agents: [{ ...agent, id: 2, name: 'Other Agent' }] });
  });
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
    </MemoryRouter>,
  );
  await act(async () => {});
  edit(exactDraft);
  localStorage.setItem('pi-draft:other', 'Keep other draft');
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit bot' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete bot' }));
  await act(async () => {});
  expect(api.deleteAgent).toHaveBeenCalledExactlyOnceWith(1);
  expect(screen.getByRole('heading', { name: 'Create a bot' })).toBeTruthy();
  expect(TestSocket.instances.every((socket) => socket.closed)).toBe(true);
  pagehide();
  act(() => vi.advanceTimersByTime(1000));
  expect(localStorage.getItem('pi-draft:other')).toBe('Keep other draft');
  expect(localStorage.getItem('pi-draft:chat')).toBeNull();
});

it('retains exact newer input after rejection and recovers it on reload', async () => {
  const command = deferred();
  vi.mocked(api.command).mockReturnValueOnce(command.promise);
  const chat = await mount();
  edit('Submitted');
  fireEvent.submit(input().closest('form')!);
  edit(exactDraft);
  await act(async () => command.reject(new Error('Prompt rejected')));
  expect(screen.getByRole('alert').textContent).toContain('Prompt rejected');
  expect(input().value).toBe(exactDraft);
  pagehide();
  chat.unmount();
  await mount();
  expect(input().value).toBe(exactDraft);
});

it('keeps editing and sending usable when storage reads, writes and removals throw', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('Storage disabled');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Quota exceeded');
  });
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new Error('Storage disabled');
  });
  render(<Conversation id="chat" onMetadata={onMetadata} />);
  await act(async () => {});
  edit(exactDraft);
  pagehide();
  expect(input().value).toBe(exactDraft);
  fireEvent.submit(input().closest('form')!);
  await act(async () => {});
  expect(api.command).toHaveBeenCalledWith('chat', { type: 'prompt', message: exactDraft.trim() });
  expect(input().value).toBe('');
  expect(screen.queryByRole('alert')).toBeNull();
  edit('Still editable');
  act(() => vi.advanceTimersByTime(250));
  expect(input().value).toBe('Still editable');
});

it('survives StrictMode effect replay and flushes only once on real cleanup', async () => {
  const chat = await mount(true);
  const write = vi.spyOn(Storage.prototype, 'setItem');
  edit(exactDraft);
  chat.unmount();
  pagehide();
  act(() => vi.advanceTimersByTime(1000));
  expect(write).toHaveBeenCalledExactlyOnceWith('pi-draft:chat', exactDraft);
  expect(TestSocket.instances.every((socket) => socket.closed)).toBe(true);
  await mount(true);
  expect(input().value).toBe(exactDraft);
  edit('After replay');
  pagehide();
  expect(localStorage.getItem('pi-draft:chat')).toBe('After replay');
});

it('updates slash discovery, warnings, errors, status and streaming partials without losing the draft', async () => {
  await mount();
  edit('/pl 日本語\n🧪');
  await act(async () => {});
  expect(api.openSession).toHaveBeenCalledExactlyOnceWith('chat');
  const socket = TestSocket.instances.at(-1)!;
  const commands = [{ name: 'plan', description: 'Plan carefully' }];
  act(() =>
    socket.emit({
      type: 'change',
      sequence: 2,
      view: sessionView({
        status: 'starting',
        commands,
        notices: [
          { type: 'warning', message: 'Live warning' },
          { type: 'error', message: 'Live extension error' },
        ],
        error: 'Live run error',
      }),
    }),
  );
  expect(screen.getByText('Starting Pi…')).toBeTruthy();
  expect(screen.getByText('Live warning').getAttribute('role')).toBe('status');
  expect(screen.getByText('Live extension error').getAttribute('role')).toBe('alert');
  expect(screen.getByText('Live run error')).toBeTruthy();
  expect(screen.getByRole('listbox')).toBeTruthy();
  const beforeStream = renders.markdown;
  act(() =>
    socket.emit({
      type: 'change',
      sequence: 3,
      view: sessionView({
        status: 'working',
        commands,
        partial: { blocks: { '0': { type: 'thinking', content: 'Live partial reasoning' } } },
      }),
    }),
  );
  expect(screen.getByText('Live partial reasoning')).toBeTruthy();
  expect(screen.getByRole('status', { name: 'Bot is working' })).toBeTruthy();
  expect(renders.markdown).toBeGreaterThan(beforeStream);
  expect(screen.queryByText('Starting Pi…')).toBeNull();
  expect(screen.queryByText('Live extension error')).toBeNull();
  expect(input().value).toBe('/pl 日本語\n🧪');
  fireEvent.keyDown(input(), { key: 'Tab' });
  expect(input().value).toBe('/plan 日本語\n🧪');
  pagehide();
  expect(localStorage.getItem('pi-draft:chat')).toBe('/plan 日本語\n🧪');
  act(() =>
    socket.emit({
      type: 'change',
      sequence: 4,
      view: sessionView({
        status: 'settled',
        commands,
        messages: [
          { role: 'user', content: 'First prompt' },
          { role: 'assistant', content: [{ type: 'text', text: 'Live final answer' }] },
        ],
      }),
    }),
  );
  expect(screen.getByText('Live final answer')).toBeTruthy();
  expect(screen.queryByText('Live partial reasoning')).toBeNull();
  expect(screen.queryByRole('status', { name: 'Bot is working' })).toBeNull();
  expect(input().value).toBe('/plan 日本語\n🧪');
});

// Exercise stale form callbacks here without changing the separately owned form tests.
describe('form save callbacks after switch-return', () => {
  const initial = { name: '' };
  const restore = (value: DraftValue) =>
    draftFields(value) && typeof value.name === 'string' ? { name: value.name } : null;
  const key = (resource: string) =>
    `pi-form-draft:${JSON.stringify([location.origin, 'web', resource])}`;

  it('does not overwrite a remounted settings draft when the previous form save completes', async () => {
    const saving = deferred();
    vi.spyOn(api, 'saveSettings').mockReturnValueOnce(saving.promise);
    const settings = () =>
      render(
        <MemoryRouter initialEntries={['/settings']}>
          <App />
        </MemoryRouter>,
      );
    const timezone = () => screen.getByRole<HTMLInputElement>('combobox', { name: 'Timezone' });
    const changeTimezone = (value: string) => fireEvent.change(timezone(), { target: { value } });
    const first = settings();
    await act(async () => {});
    changeTimezone('Asia/Tokyo');
    fireEvent.click(screen.getByRole('button', { name: 'Save defaults' }));
    expect(api.saveSettings).toHaveBeenCalledExactlyOnceWith({
      model: null,
      thinking_level: 'off',
      timezone: 'Asia/Tokyo',
    });
    expect(timezone().matches(':disabled')).toBe(false);
    changeTimezone('UTC');
    first.unmount();

    const second = settings();
    await act(async () => {});
    expect(timezone().value).toBe('UTC');
    changeTimezone('America/New_York');
    pagehide();
    const draftKey = key('settings:defaults');
    expect(JSON.parse(localStorage.getItem(draftKey)!).timezone).toBe('America/New_York');
    await act(async () => saving.resolve());
    expect(timezone().value).toBe('America/New_York');
    expect.soft(JSON.parse(localStorage.getItem(draftKey)!).timezone).toBe('America/New_York');
    second.unmount();
    settings();
    await act(async () => {});
    expect(timezone().value).toBe('America/New_York');
  });

  it('preserves newer edits and the other resource when an old save finishes after returning', () => {
    const hook = renderHook(({ resource }) => useFormDraft(resource, initial, restore), {
      initialProps: { resource: 'bot:1' },
    });
    const submitted = { name: 'Submitted' };
    act(() => hook.result.current.setValue(submitted));
    const finish = hook.result.current.clear;
    hook.rerender({ resource: 'bot:2' });
    act(() => hook.result.current.setValue({ name: 'Second' }));
    hook.rerender({ resource: 'bot:1' });
    act(() => hook.result.current.setValue({ name: exactDraft }));
    act(() => finish(submitted));
    expect(hook.result.current.value).toEqual({ name: exactDraft });
    expect(hook.result.current.dirty).toBe(true);
    act(() => vi.advanceTimersByTime(1000));
    expect(localStorage.getItem(key('bot:1'))).toBe(JSON.stringify({ name: exactDraft }));
    expect(localStorage.getItem(key('bot:2'))).toBe('{"name":"Second"}');
    hook.unmount();
    const next = renderHook(() => useFormDraft('bot:1', initial, restore));
    expect(next.result.current.value).toEqual({ name: exactDraft });
  });
});
