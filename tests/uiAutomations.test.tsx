// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';

import type { DesktopBridge, WorkspaceState } from '../src/shared/desktop.ts';
import { App } from '../src/ui/App.tsx';
import { AutomationEditor } from '../src/ui/components/automationEditor.tsx';
import { api } from '../src/ui/api.ts';
import { ApiError } from '../src/ui/apiRequest.ts';
import { scheduleDescription, scheduleParts } from '../src/ui/components/automationSchedule.tsx';
import { agent, mockWorkspace } from './uiFixtures.ts';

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

function pendingAutomationSave() {
  let resolve!: (value: Awaited<ReturnType<typeof api.saveAutomation>>) => void;
  let reject!: (error: ApiError) => void;
  const promise = new Promise<Awaited<ReturnType<typeof api.saveAutomation>>>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const pendingAutomationInput = {
  agent_id: 1,
  job_name: 'Pending task',
  user_prompt: 'Keep this scheduled prompt',
  enabled: true,
  can_overlap: true,
};

async function fillPendingAutomation(user: ReturnType<typeof userEvent.setup>, editing: boolean) {
  await screen.findByText(/Europe\/Berlin/);
  const name = screen.getByLabelText('Automation name');
  await user.clear(name);
  await user.type(name, pendingAutomationInput.job_name);
  const prompt = screen.getByLabelText('Prompt');
  await user.clear(prompt);
  await user.type(prompt, pendingAutomationInput.user_prompt);
  const repeat = screen.getByLabelText('Repeat');
  await user.selectOptions(repeat, editing ? 'custom' : 'weekly');
  const schedule = screen.getByLabelText(editing ? 'Schedule' : 'Time');
  if (editing) {
    await user.clear(schedule);
    await user.type(schedule, '0 */2 * * *');
  } else {
    fireEvent.change(schedule, { target: { value: '08:30' } });
    await user.selectOptions(screen.getByLabelText('Day'), '5');
  }
  await user.click(screen.getByLabelText('Enabled'));
  await user.click(screen.getByText('Advanced run options', { selector: 'summary' }));
  await user.click(screen.getByLabelText('Allow overlapping runs'));
  return { name, prompt, repeat, schedule };
}

type AutomationControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function automationSnapshot(controls: Array<AutomationControl>) {
  return controls.map((field) => ({
    value: field.value,
    checked: field instanceof HTMLInputElement ? field.checked : null,
  }));
}

function expectAutomationControls(controls: Array<HTMLElement>, disabled: boolean) {
  for (const field of controls) expect(field.matches(':disabled')).toBe(disabled);
}

const initialPendingAutomation = {
  id: 7,
  session_id: 'chat',
  agent_id: 1,
  job_name: 'Daily review',
  user_prompt: 'Review',
  schedule: '0 9 * * *',
  enabled: false,
  can_overlap: false,
};

function mountPendingAutomation(editing: boolean) {
  const onSaved = vi.fn(() => view.unmount());
  const onCancel = vi.fn(() => view.unmount());
  const view = render(
    <MemoryRouter>
      <AutomationEditor
        automation={editing ? initialPendingAutomation : undefined}
        agentId={1}
        onSaved={onSaved}
        onCancel={onCancel}
      />
    </MemoryRouter>,
  );
  return { onSaved, onCancel };
}

it.each(['create', 'edit'] as const)(
  'locks automation %s fields, schedule and run options during save and permits a retained retry',
  async (mode) => {
    const editing = mode === 'edit';
    const id = editing ? initialPendingAutomation.id : undefined;
    const first = pendingAutomationSave();
    const retry = pendingAutomationSave();
    const save = vi
      .spyOn(api, 'saveAutomation')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retry.promise);
    const { onSaved, onCancel } = mountPendingAutomation(editing);
    const user = userEvent.setup();
    const fields = await fillPendingAutomation(user, editing);
    const controls = Array.from(
      screen.getByRole('form').querySelectorAll<AutomationControl>('input, textarea, select'),
    );
    const snapshot = automationSnapshot(controls);
    const payload = { ...pendingAutomationInput, schedule: editing ? '0 */2 * * *' : '30 8 * * 5' };
    const submit = screen.getByRole('button', { name: 'Save automation' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    await user.click(submit);
    expectAutomationControls([...controls, submit, cancel], true);
    await user.type(fields.name, ' changed');
    await user.type(fields.prompt, ' changed');
    await user.type(fields.schedule, editing ? 'changed' : '11:00');
    await user.selectOptions(fields.repeat, 'daily');
    if (!editing) await user.selectOptions(screen.getByLabelText('Day'), '1');
    await user.click(screen.getByLabelText('Enabled'));
    await user.click(screen.getByLabelText('Allow overlapping runs'));
    await user.click(submit);
    await user.click(cancel);
    expect(automationSnapshot(controls)).toEqual(snapshot);
    expect(save).toHaveBeenCalledExactlyOnceWith(payload, id);
    expect(onSaved).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole('form')).toBeTruthy();

    await act(async () =>
      first.reject(
        new ApiError('Check automation fields', 422, {
          schedule: ['Schedule needs correction'],
          job_name: ['Name needs correction'],
        }),
      ),
    );
    await screen.findByText('Name needs correction');
    expect(screen.getByText('Check automation fields')).toBeTruthy();
    expect(automationSnapshot(controls)).toEqual(snapshot);
    expectAutomationControls([...controls, submit, cancel], false);
    expect(document.activeElement).toBe(fields.name);
    await user.click(submit);
    expectAutomationControls([...controls, submit, cancel], true);
    expect(automationSnapshot(controls)).toEqual(snapshot);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenNthCalledWith(2, payload, id);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole('form')).toBeTruthy();
    await act(async () =>
      retry.resolve({ automation: { ...initialPendingAutomation, ...payload } }),
    );
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(
      editing ? 'Automation changes saved.' : 'Automation created. Scheduled runs enabled.',
    );
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.queryByRole('form')).toBeNull();
  },
);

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

it('explains the enabled state truthfully and announces creation after the editor closes', async () => {
  vi.spyOn(api, 'saveAutomation').mockResolvedValue({
    automation: {
      id: 9,
      session_id: 'new',
      agent_id: 1,
      job_name: 'Daily task',
      schedule: '0 9 * * *',
      user_prompt: 'Review my plan',
      enabled: true,
      can_overlap: false,
    },
  });
  const form = await mount();
  fireEvent.change(form.getByLabelText('Automation name'), { target: { value: 'Daily task' } });
  fireEvent.change(form.getByLabelText('Prompt'), { target: { value: 'Review my plan' } });
  expect(form.getByText('Paused. Enable scheduled runs when you are ready.')).toBeTruthy();
  fireEvent.click(form.getByLabelText('Enabled'));
  expect(form.getByText('Scheduled runs will start at the next matching time.')).toBeTruthy();
  fireEvent.click(form.getByRole('button', { name: 'Save automation' }));
  await screen.findByText('Automation created. Scheduled runs enabled.');
  expect(screen.queryByRole('form', { name: 'New automation' })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New automation' })),
  );
});

it('focuses the automation field that needs correction without losing its value', async () => {
  vi.spyOn(api, 'saveAutomation').mockRejectedValue(
    new ApiError('Check prompt', 422, { user_prompt: ['Add more detail'] }),
  );
  const form = await mount();
  fireEvent.change(form.getByLabelText('Automation name'), { target: { value: 'Task' } });
  const prompt = form.getByLabelText('Prompt');
  fireEvent.change(prompt, { target: { value: 'Keep this' } });
  fireEvent.click(form.getByRole('button', { name: 'Save automation' }));
  await screen.findByText('Add more detail');
  expect(document.activeElement).toBe(prompt);
  expect((prompt as HTMLTextAreaElement).value).toBe('Keep this');
});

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
