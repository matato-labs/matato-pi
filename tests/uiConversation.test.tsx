// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../src/ui/App.js';
import { api } from '../src/ui/api.js';
import { mockWorkspace, session, sessionView, TestSocket } from './uiFixtures.js';

beforeEach(() => {
  localStorage.clear();
  mockWorkspace();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function mount(path = '/sessions/chat') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}
const messageInput = () => screen.getByRole('textbox', { name: 'Message' });

it('hides informational extension notices but keeps warnings, errors and chat history', async () => {
  vi.mocked(api.snapshot).mockResolvedValue({
    sequence: 1,
    metadata: session,
    view: sessionView({
      notices: [
        { message: 'Ponytail loaded: ultra', type: 'info' },
        { message: 'Extension status' },
        { message: 'Extension warning', type: 'warning' },
        { message: 'Extension failed', type: 'error' },
      ],
    }),
  });
  mount();
  await screen.findByText('First reply');
  expect(screen.queryByText('Ponytail loaded: ultra')).toBeNull();
  expect(screen.queryByText('Extension status')).toBeNull();
  expect(screen.getByText('Extension warning').getAttribute('role')).toBe('status');
  expect(screen.getByRole('alert').textContent).toBe('Extension failed');
  expect(screen.getByText('First prompt')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  act(() =>
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 2,
      view: sessionView({ notices: [{ message: 'Live info notice', type: 'info' }] }),
    }),
  );
  expect(screen.queryByText('Live info notice')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('reads offline history without starting Pi, preserves drafts and keeps rejected input', async () => {
  const rendered = mount();
  const input = await screen.findByRole('textbox', { name: 'Message' });
  expect(api.openSession).not.toHaveBeenCalled();
  expect(api.models).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  fireEvent.change(input, { target: { value: 'Reject this' } });
  expect(localStorage.getItem('pi-draft:chat')).toBe('Reject this');
  vi.mocked(api.command).mockRejectedValueOnce(new Error('Prompt rejected'));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByRole('alert');
  expect((messageInput() as HTMLTextAreaElement).value).toBe('Reject this');
  expect(api.command).toHaveBeenCalledWith('chat', { type: 'prompt', message: 'Reject this' });
  rendered.unmount();
  mount();
  await screen.findByRole('textbox', { name: 'Message' });
  expect((messageInput() as HTMLTextAreaElement).value).toBe('Reject this');
});

it('steers with Enter, follows up with Alt+Enter, and restores both queues on Escape', async () => {
  vi.mocked(api.snapshot).mockResolvedValue({
    sequence: 1,
    metadata: session,
    view: sessionView({ status: 'working', queue: { steering: ['Steer'], followUp: ['Next'] } }),
  });
  mount();
  await screen.findByRole('textbox', { name: 'Message' });
  fireEvent.change(messageInput(), { target: { value: 'Change direction' } });
  fireEvent.keyDown(messageInput(), { key: 'Enter' });
  await waitFor(() => expect(api.command).toHaveBeenCalledWith('chat', { type: 'steer', message: 'Change direction' }));
  await waitFor(() => expect((messageInput() as HTMLTextAreaElement).value).toBe(''));
  fireEvent.change(messageInput(), { target: { value: 'Run tests' } });
  fireEvent.keyDown(messageInput(), { key: 'Enter', altKey: true });
  await waitFor(() => expect(api.command).toHaveBeenCalledWith('chat', { type: 'follow_up', message: 'Run tests' }));
  await waitFor(() => expect((messageInput() as HTMLTextAreaElement).value).toBe(''));
  fireEvent.change(messageInput(), { target: { value: 'Draft' } });
  fireEvent.keyDown(messageInput(), { key: 'Escape' });
  await waitFor(() => expect((messageInput() as HTMLTextAreaElement).value).toBe('Steer\n\nNext\n\nDraft'));
  expect(api.command).toHaveBeenLastCalledWith('chat', { type: 'abort' });
});

it('selects slash commands without sending, preserves arguments and allows IME/newlines', async () => {
  vi.mocked(api.snapshot).mockResolvedValue({
    sequence: 1,
    view: sessionView({
      commands: [{ name: 'plan', description: 'Plan work', sourceInfo: { path: '/prompts/plan.md' } }],
    }),
  });
  mount();
  await screen.findByRole('textbox', { name: 'Message' });
  fireEvent.change(messageInput(), { target: { value: '/pl argument' } });
  fireEvent.keyDown(messageInput(), { key: 'Tab' });
  expect((messageInput() as HTMLTextAreaElement).value).toBe('/plan argument');
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.keyDown(messageInput(), { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(messageInput(), { key: 'Enter', isComposing: true });
  expect(api.command).not.toHaveBeenCalled();
});

it('resynchronizes gaps, ignores duplicate changes and applies editor/title hints once', async () => {
  mount();
  await screen.findByRole('textbox', { name: 'Message' });
  const socket = TestSocket.instances[0]!;
  act(() =>
    socket.emit({
      type: 'change',
      sequence: 2,
      view: sessionView({ editor_text: { id: 'hint', text: 'Suggested text' }, title: 'Live title' }),
    }),
  );
  expect((messageInput() as HTMLTextAreaElement).value).toBe('Suggested text');
  expect(document.title).toBe('Live title');
  fireEvent.change(messageInput(), { target: { value: 'Edited suggestion' } });
  act(() =>
    socket.emit({ type: 'change', sequence: 2, view: sessionView({ editor_text: { id: 'other', text: 'stale' } }) }),
  );
  expect((messageInput() as HTMLTextAreaElement).value).toBe('Edited suggestion');
  vi.mocked(api.snapshot).mockResolvedValue({
    sequence: 4,
    view: sessionView({ editor_text: { id: 'hint', text: 'Suggested text' } }),
  });
  act(() => socket.emit({ type: 'change', sequence: 4, view: sessionView({ error: 'Do not apply gap' }) }));
  await waitFor(() => expect(api.snapshot).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('Do not apply gap')).toBeNull();
  expect((messageInput() as HTMLTextAreaElement).value).toBe('Edited suggestion');
});

it('submits extension editor responses and changes model/thinking through typed commands', async () => {
  vi.mocked(api.snapshot).mockResolvedValue({
    sequence: 1,
    view: sessionView({
      status: 'waiting_for_input',
      dialog: { id: 'editor', method: 'editor', title: 'Edit task', prefill: 'Original' },
      model: { provider: 'test', id: 'model' },
      thinking_level: 'off',
    }),
  });
  mount();
  const editor = await screen.findByRole('textbox', { name: 'Your response' });
  fireEvent.change(editor, { target: { value: 'Changed task' } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() =>
    expect(api.respond).toHaveBeenCalledWith('chat', {
      type: 'extension_ui_response',
      id: 'editor',
      value: 'Changed task',
    }),
  );
  const select = await screen.findByRole('combobox', { name: 'Thinking level' });
  await waitFor(() => expect((select as HTMLSelectElement).disabled).toBe(false));
  fireEvent.change(select, { target: { value: 'high' } });
  await waitFor(() => expect(api.command).toHaveBeenCalledWith('chat', { type: 'set_thinking_level', level: 'high' }));
});

it('cancels automation deletion and preserves its session after confirmed deletion', async () => {
  const remove = vi.spyOn(api, 'deleteAutomation').mockResolvedValue();
  vi.mocked(api.sessions).mockResolvedValue({
    sessions: [{ ...session, id: 'scheduled', name: 'Automation history' }],
    total: 1,
    page: 1,
    page_size: 50,
  });
  mount('/?agent=1');
  const menu = await screen.findByRole('button', { name: 'Actions for automation Daily review' });
  expect(screen.queryByRole('button', { name: 'Delete automation Daily review' })).toBeNull();
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole('button', { name: 'Delete automation Daily review' }));
  expect(remove).not.toHaveBeenCalled();
  expect(screen.getByText('Delete this automation? Its session will be preserved.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel deletion' }));
  expect(screen.queryByRole('button', { name: 'Confirm deletion of automation Daily review' })).toBeNull();
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete automation Daily review' }));
  vi.mocked(api.automations).mockResolvedValue({ automations: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion of automation Daily review' }));
  await screen.findByText('No automations yet.');
  expect(remove).toHaveBeenCalledExactlyOnceWith(7);
  expect(api.deleteSession).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'Automation history' }).getAttribute('href')).toBe('/sessions/scheduled');
});

it('keeps a failed automation deletion visible and allows retry', async () => {
  const remove = vi
    .spyOn(api, 'deleteAutomation')
    .mockRejectedValueOnce(new Error('Delete failed'))
    .mockResolvedValue();
  mount('/?agent=1');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for automation Daily review' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete automation Daily review' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion of automation Daily review' }));
  await screen.findByText('Delete failed');
  expect(screen.getByRole('link', { name: 'Daily review' })).toBeTruthy();
  expect(api.deleteSession).not.toHaveBeenCalled();
  vi.mocked(api.automations).mockResolvedValue({ automations: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion of automation Daily review' }));
  await screen.findByText('No automations yet.');
  expect(remove).toHaveBeenCalledTimes(2);
});

it('scopes automations to the selected agent, preserves disabled jobs and confirms deletion', async () => {
  mount('/?agent=1');
  const link = await screen.findByRole('link', { name: 'Daily review' });
  expect(link.getAttribute('href')).toBe('/sessions/scheduled');
  expect(screen.queryByRole('link', { name: 'Other job' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Delete Review' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Review' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete Review' }));
  expect(api.deleteSession).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion of Review' }));
  await waitFor(() => expect(api.deleteSession).toHaveBeenCalledWith('chat'));
  const search = screen.getByRole('searchbox', { name: 'Search' });
  expect(search.getAttribute('placeholder')).toBe('Search');
  expect(search.closest('.sidebarHeader')).not.toBeNull();
  expect(screen.getAllByRole('searchbox')).toHaveLength(1);
  fireEvent.change(search, { target: { value: 'needle' } });
  await waitFor(() =>
    expect(api.sessions).toHaveBeenCalledWith(
      { agentId: 1, search: 'needle', archived: false, page: 1 },
      expect.any(AbortSignal),
    ),
  );
});
