// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
import { ApiError } from '../src/ui/apiRequest.ts';
import { socketReads, agent, mockWorkspace } from './uiFixtures.ts';

beforeEach(() => {
  mockWorkspace();
  localStorage.clear();
  vi.stubGlobal('innerWidth', 1280);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Location() {
  const location = useLocation();
  return <output aria-label="Current route">{location.pathname}</output>;
}

async function mount() {
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
      <Location />
    </MemoryRouter>,
  );
  const draft = await screen.findByRole('textbox', { name: 'Message' });
  await screen.findByRole('button', { name: 'Edit automation Daily review' });
  fireEvent.change(draft, { target: { value: 'Keep my draft' } });
  return draft;
}

function conversationStayed(draft: HTMLElement) {
  expect(screen.getByLabelText('Current route').textContent).toBe('/sessions/chat');
  expect(screen.getByRole('heading', { name: 'Review' })).toBeTruthy();
  expect(screen.getByText('First reply')).toBeTruthy();
  expect((draft as HTMLTextAreaElement).value).toBe('Keep my draft');
  expect(socketReads.snapshot).toHaveBeenCalledTimes(1);
  expect(api.createSession).not.toHaveBeenCalled();
}

it('saves every bot override inline and keeps the current conversation and draft', async () => {
  vi.spyOn(api, 'saveAgent').mockResolvedValue({ agent: { ...agent, name: 'Updated' } });
  const draft = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'Edit bot' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Updated ' } });
  fireEvent.change(screen.getByLabelText('Instructions'), {
    target: { value: 'New instructions' },
  });
  fireEvent.change(screen.getByLabelText(/Avatar initials/), { target: { value: 'UP' } });
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'test/model' } });
  fireEvent.change(screen.getByLabelText('Thinking level'), { target: { value: 'high' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save bot' }));
  await screen.findByRole('button', { name: 'Edit bot' });
  expect(api.saveAgent).toHaveBeenCalledExactlyOnceWith(
    {
      name: 'Updated',
      instructions: 'New instructions',
      avatar_ref: 'UP',
      model: 'test/model',
      thinking_level: 'high',
    },
    1,
  );
  conversationStayed(draft);
});

it('keeps bot validation and draft on failure without a Cancel action', async () => {
  vi.spyOn(api, 'saveAgent').mockRejectedValue(
    new ApiError('Name already exists', 422, { name: ['Already exists'] }),
  );
  const draft = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'Edit bot' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Duplicate' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save bot' }));
  await screen.findByRole('alert');
  expect(screen.getByLabelText(/^Name/).getAttribute('aria-invalid')).toBe('true');
  expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Duplicate');
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close bot details' }));
  await waitFor(() => expect(Object.values(localStorage).join('')).toContain('Duplicate'));
  expect(api.saveAgent).toHaveBeenCalledTimes(1);
  conversationStayed(draft);
});

it('saves automation name, schedule, prompt, enabled and overlap inline for the selected bot', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetcher);
  const draft = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'Edit automation Daily review' }));
  const form = screen.getByRole('form', { name: 'Edit automation Daily review' });
  await within(form).findByText(/Europe\/Berlin/);
  fireEvent.change(within(form).getByLabelText('Automation name'), {
    target: { value: 'Weekly review' },
  });
  fireEvent.change(within(form).getByLabelText('Repeat'), { target: { value: 'custom' } });
  fireEvent.change(within(form).getByLabelText('Schedule'), { target: { value: '30 10 * * 1' } });
  fireEvent.change(within(form).getByLabelText('Prompt'), {
    target: { value: 'Review weekly progress' },
  });
  fireEvent.click(within(form).getByLabelText('Enabled'));
  fireEvent.click(within(form).getByLabelText('Allow overlapping runs'));
  fireEvent.click(within(form).getByRole('button', { name: 'Save automation' }));
  await waitFor(() =>
    expect(screen.queryByRole('form', { name: 'Edit automation Daily review' })).toBeNull(),
  );
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    '/api/automations/7',
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({
        job_name: 'Weekly review',
        agent_id: 1,
        schedule: '30 10 * * 1',
        user_prompt: 'Review weekly progress',
        enabled: true,
        can_overlap: true,
      }),
    }),
  );
  conversationStayed(draft);
});

it('retains automation validation on error, retries, and cancels without saving', async () => {
  const original = (await api.automations()).automations[0]!;
  const save = vi
    .spyOn(api, 'saveAutomation')
    .mockRejectedValueOnce(
      new ApiError('Invalid schedule', 422, { schedule: ['Use a valid cron expression'] }),
    )
    .mockResolvedValue({ automation: original });
  const draft = await mount();
  fireEvent.click(screen.getByRole('button', { name: 'Edit automation Daily review' }));
  await screen.findByText(/Europe\/Berlin/);
  fireEvent.change(screen.getByLabelText('Repeat'), { target: { value: 'custom' } });
  fireEvent.change(screen.getByLabelText('Schedule'), { target: { value: 'invalid' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save automation' }));
  await screen.findByText('Use a valid cron expression');
  expect(screen.getByLabelText(/^Schedule/).getAttribute('aria-invalid')).toBe('true');
  expect((screen.getByLabelText(/^Schedule/) as HTMLInputElement).value).toBe('invalid');
  fireEvent.change(screen.getByLabelText(/^Schedule/), { target: { value: '0 8 * * *' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save automation' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save automation' })).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Edit automation Daily review' }));
  fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 'Discard this' } });
  fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Edit automation Daily review' }));
  expect((screen.getByLabelText('Prompt') as HTMLTextAreaElement).value).toBe('Review');
  expect(save).toHaveBeenCalledTimes(2);
  conversationStayed(draft);
});

function iconAction(name: string, _title = name, root: HTMLElement = document.body) {
  const button = within(root).getByRole('button', { name });
  expect(button.getAttribute('aria-label') || button.textContent?.trim()).toBe(name);
  expect(button.querySelector('span')?.className).toBe('hidden');
  expect(button.className).toContain('min-h-11 min-w-11');
  expect(button.className).not.toContain('pointer:coarse');
  return button;
}

it('labels icon-only bot actions and exposes save progress without changing the accessible name', async () => {
  let resolveSave = (_result: Awaited<ReturnType<typeof api.saveAgent>>) => {};
  vi.spyOn(api, 'saveAgent').mockReturnValue(
    new Promise((resolve) => {
      resolveSave = resolve;
    }),
  );
  const draft = await mount();
  iconAction('Close bot details');
  fireEvent.click(iconAction('Edit bot'));
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  iconAction('Delete');
  const save = iconAction('Save bot');
  expect(save.getAttribute('aria-busy')).toBe('false');
  fireEvent.click(save);
  expect(iconAction('Save bot').getAttribute('aria-busy')).toBe('true');
  expect((save as HTMLButtonElement).disabled).toBe(true);
  resolveSave({ agent });
  await screen.findByRole('button', { name: 'Edit bot' });
  conversationStayed(draft);
});

it('keeps deletion confirmation and cancellation as labelled icons without deleting on cancel', async () => {
  const remove = vi.spyOn(api, 'deleteAgent').mockResolvedValue();
  const draft = await mount();
  fireEvent.click(iconAction('Edit bot'));
  fireEvent.click(iconAction('Delete'));
  const confirmation = screen.getByText(/Delete this bot\?/).parentElement!;
  iconAction('Delete bot', 'Delete bot', confirmation);
  fireEvent.click(iconAction('Cancel', 'Cancel', confirmation));
  expect(remove).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(iconAction('Delete'));
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull();
  fireEvent.click(iconAction('Close bot details'));
  conversationStayed(draft);
});

it('labels automation edit, save, cancel and deletion icons and preserves pending feedback', async () => {
  const original = (await api.automations()).automations[0]!;
  let resolveSave = (_result: Awaited<ReturnType<typeof api.saveAutomation>>) => {};
  vi.spyOn(api, 'saveAutomation').mockReturnValue(
    new Promise((resolve) => {
      resolveSave = resolve;
    }),
  );
  const remove = vi.spyOn(api, 'deleteAutomation').mockResolvedValue();
  const draft = await mount();
  fireEvent.click(iconAction('Edit automation Daily review'));
  const form = screen.getByRole('form', { name: 'Edit automation Daily review' });
  await within(form).findByText(/Europe\/Berlin/);
  iconAction('Cancel', 'Cancel', form);
  const save = iconAction('Save automation', 'Save automation', form);
  expect(save.getAttribute('aria-busy')).toBe('false');
  fireEvent.click(save);
  expect(iconAction('Save automation').getAttribute('aria-busy')).toBe('true');
  expect((save as HTMLButtonElement).disabled).toBe(true);
  resolveSave({ automation: original });
  await waitFor(() =>
    expect(screen.queryByRole('form', { name: 'Edit automation Daily review' })).toBeNull(),
  );
  fireEvent.click(iconAction('Actions for automation Daily review'));
  fireEvent.click(iconAction('Delete automation Daily review'));
  iconAction('Confirm deletion of automation Daily review');
  fireEvent.click(iconAction('Cancel deletion'));
  expect(remove).not.toHaveBeenCalled();
  iconAction('Delete automation Daily review');
  conversationStayed(draft);
});

it('never exposes automation editing or deletion for an archived bot', async () => {
  vi.mocked(api.agents).mockResolvedValue({
    agents: [{ ...agent, archived_at: '2026-06-16T12:00:00Z' }],
  });
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
    </MemoryRouter>,
  );
  await screen.findByText('This bot is archived. Conversation history is read-only.');
  expect(screen.queryByRole('button', { name: 'Edit automation Daily review' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Actions for automation Daily review' })).toBeNull();
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
});
