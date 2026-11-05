// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import type { DesktopBridge, WorkspaceState } from '../src/shared/desktop.js';
import { App } from '../src/ui/App.js';
import { AutomationEditor } from '../src/ui/components/automationEditor.js';
import { api, ApiError } from '../src/ui/api.js';
import { scheduleDescription, scheduleParts } from '../src/ui/components/automationSchedule.js';
import { agent, mockWorkspace } from './uiFixtures.js';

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

async function mount() {
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'New automation' }));
  const form = screen.getByRole('form', { name: 'New automation' });
  await within(form).findByText(/Europe\/Berlin/);
  return within(form);
}

it.each([
  ['0 9 * * *', 'Every day at 09:00'],
  ['30 10 * * 1-5', 'Weekdays at 10:30'],
  ['5 0 * * 0', 'Every Sunday at 00:05'],
  ['0 */2 * * *', 'Custom: 0 */2 * * *'],
])('describes %s without changing its meaning', (schedule, description) => {
  expect(scheduleDescription(schedule)).toBe(description);
});

it.each(['60 9 * * *', '0 24 * * *', '0 9 * * 7', '0 9 1 * *', 'invalid'])(
  'does not treat unsupported cron %s as a simple preset',
  (schedule) => {
    expect(scheduleParts(schedule)).toBeNull();
  },
);

it('creates a paused weekday automation for the selected bot and preserves the conversation', async () => {
  const save = vi.spyOn(api, 'saveAutomation').mockResolvedValue({
    automation: {
      id: 9,
      session_id: 'new',
      agent_id: 1,
      job_name: 'Daily plan',
      schedule: '30 8 * * 1-5',
      user_prompt: 'Help plan my day',
      enabled: false,
      can_overlap: false,
    },
  });
  const form = await mount();
  fireEvent.change(form.getByLabelText('Automation name'), { target: { value: 'Daily plan' } });
  fireEvent.change(form.getByLabelText('Repeat'), { target: { value: 'weekdays' } });
  fireEvent.change(form.getByLabelText('Time'), { target: { value: '08:30' } });
  fireEvent.change(form.getByLabelText('Prompt'), { target: { value: 'Help plan my day' } });
  expect(form.getByText(/Weekdays at 08:30/)).toBeTruthy();
  expect((form.getByLabelText('Enabled') as HTMLInputElement).checked).toBe(false);
  fireEvent.click(form.getByRole('button', { name: 'Save automation' }));
  await waitFor(() => expect(screen.queryByRole('form', { name: 'New automation' })).toBeNull());
  expect(save).toHaveBeenCalledExactlyOnceWith(
    {
      agent_id: 1,
      job_name: 'Daily plan',
      schedule: '30 8 * * 1-5',
      user_prompt: 'Help plan my day',
      enabled: false,
      can_overlap: false,
    },
    undefined,
  );
  expect(screen.getByText('First reply')).toBeTruthy();
  expect(api.createSession).not.toHaveBeenCalled();
});

it('requires a known timezone and offers recovery before saving', async () => {
  vi.mocked(api.settings).mockRejectedValueOnce(new Error('Offline'));
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'New automation' }));
  await screen.findByText(/Could not load the schedule timezone/);
  expect(
    (screen.getByRole('button', { name: 'Save automation' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Retry timezone' }));
  await screen.findByText(/Europe\/Berlin/);
  expect(
    (screen.getByRole('button', { name: 'Save automation' }) as HTMLButtonElement).disabled,
  ).toBe(false);
});

it('preserves custom schedules and the entered prompt on an API validation error', async () => {
  vi.spyOn(api, 'saveAutomation').mockRejectedValue(
    new ApiError('Invalid schedule', 422, { schedule: ['Use a valid cron expression'] }),
  );
  const form = await mount();
  fireEvent.change(form.getByLabelText('Automation name'), { target: { value: 'Review' } });
  fireEvent.change(form.getByLabelText('Repeat'), { target: { value: 'custom' } });
  expect((form.getByLabelText('Schedule') as HTMLInputElement).value).toBe('0 9 * * *');
  fireEvent.change(form.getByLabelText('Schedule'), { target: { value: 'invalid' } });
  fireEvent.change(form.getByLabelText('Prompt'), { target: { value: 'Keep this prompt' } });
  fireEvent.click(form.getByRole('button', { name: 'Save automation' }));
  await screen.findByText('Use a valid cron expression');
  expect((form.getByLabelText('Schedule') as HTMLInputElement).value).toBe('invalid');
  expect((form.getByLabelText('Prompt') as HTMLTextAreaElement).value).toBe('Keep this prompt');
});

it('builds a weekly schedule without requiring cron syntax', async () => {
  const form = await mount();
  fireEvent.change(form.getByLabelText('Repeat'), { target: { value: 'weekly' } });
  fireEvent.change(form.getByLabelText('Day'), { target: { value: '5' } });
  fireEvent.change(form.getByLabelText('Time'), { target: { value: '17:15' } });
  expect(form.getByText(/Every Friday at 17:15/)).toBeTruthy();
  fireEvent.change(form.getByLabelText('Repeat'), { target: { value: 'custom' } });
  expect((form.getByLabelText('Schedule') as HTMLInputElement).value).toBe('15 17 * * 5');
});

it('recovers a new automation after navigation and clears it after explicit cancel', async () => {
  const form = await mount();
  fireEvent.change(form.getByLabelText('Prompt'), { target: { value: 'Keep my scheduled task' } });
  fireEvent.click(form.getByRole('link', { name: 'Change timezone' }));
  fireEvent.click(await screen.findByRole('link', { name: 'Conversations' }));
  fireEvent.click(await screen.findByRole('button', { name: 'New automation' }));
  expect((screen.getByLabelText('Prompt') as HTMLTextAreaElement).value).toBe(
    'Keep my scheduled task',
  );
  expect(screen.getByText('Recovered your unsaved automation.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'New automation' }));
  expect((screen.getByLabelText('Prompt') as HTMLTextAreaElement).value).toBe('');
  expect(screen.queryByText('Recovered your unsaved automation.')).toBeNull();
});

it.each([
  ['0 18 * * 5', 'weekly', '0 19 * * 5'],
  ['0 */2 * * 1-5', 'custom', '0 */2 * * 1-5'],
])(
  'hydrates desktop schedule %s before initializing repeat controls',
  async (schedule, repeat, expected) => {
    let finish = (_state: WorkspaceState) => {};
    const state = new Promise<WorkspaceState>((resolve) => {
      finish = resolve;
    });
    const desktop: DesktopBridge = {
      platform: 'linux',
      sandboxed: true,
      contextIsolated: true,
      workspaces: { state: vi.fn(() => state), connect: vi.fn(() => state) },
      connections: {
        list: vi.fn(async () => ({ activeId: 'local', remotes: [] })),
        save: vi.fn(async () => ({ activeId: 'local', remotes: [] })),
        remove: vi.fn(async () => ({ activeId: 'local', remotes: [] })),
      },
    };
    vi.stubGlobal('desktop', desktop);
    const value = {
      agent_id: 1,
      job_name: 'Recovered task',
      user_prompt: 'Keep my task',
      schedule,
      enabled: true,
      can_overlap: false,
    };
    localStorage.setItem(
      `pi-form-draft:${JSON.stringify([location.origin, 'office', 'automation:new:1'])}`,
      JSON.stringify(value),
    );
    const save = vi
      .spyOn(api, 'saveAutomation')
      .mockResolvedValue({ automation: { ...value, id: 9, session_id: 'new' } });
    render(
      <MemoryRouter>
        <AutomationEditor agentId={1} onSaved={vi.fn()} onCancel={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.queryByLabelText('Repeat')).toBeNull();
    await act(async () =>
      finish({ targets: [], loadedId: 'office', pendingId: null, local: false, error: null }),
    );
    await screen.findByText('Recovered your unsaved automation.');
    expect((screen.getByLabelText('Repeat') as HTMLSelectElement).value).toBe(repeat);
    if (repeat === 'weekly')
      fireEvent.change(screen.getByLabelText('Time'), { target: { value: '19:00' } });
    else expect((screen.getByLabelText('Schedule') as HTMLInputElement).value).toBe(schedule);
    fireEvent.click(screen.getByRole('button', { name: 'Save automation' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledExactlyOnceWith({ ...value, schedule: expected }, undefined),
    );
  },
);

it('does not offer new automation for an archived bot', async () => {
  vi.mocked(api.agents).mockResolvedValue({ agents: [{ ...agent, archived_at: '2026-11-05' }] });
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
    </MemoryRouter>,
  );
  await screen.findByText('This bot is archived. Conversation history is read-only.');
  expect(screen.queryByRole('button', { name: 'New automation' })).toBeNull();
});
