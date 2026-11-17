// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { WorkspaceSelector } from '../../../src/ui/components/workspaceSelector.tsx';
import { desktop } from '../../support/ui/desktop.ts';
import { markup, renderUi, staticUi } from '../../support/ui/render.tsx';

it('renders no desktop selector in the web app', () => {
  expect(staticUi(<WorkspaceSelector />)).toMatchSnapshot();
});

it('connects directly from the computer list and closes with focus on success', async () => {
  const bridge = desktop();
  const connected = { ...(await bridge.workspaces.state()), loadedId: 'office', local: false };
  let complete!: () => void;
  vi.mocked(bridge.workspaces.connect).mockImplementation(async () => {
    await new Promise<void>((resolve) => {
      complete = resolve;
    });
    vi.mocked(bridge.workspaces.state).mockResolvedValue(connected);
    return connected;
  });
  const user = userEvent.setup();
  const { container } = renderUi(<WorkspaceSelector />);
  await screen.findByText('Current machine: Local.');
  expect(markup(container)).toMatchSnapshot();
  const trigger = screen.getByRole('button', { name: 'Switch machine' });
  await user.click(trigger);
  const local = screen.getByRole<HTMLInputElement>('radio', { name: 'Local' });
  const office = screen.getByRole<HTMLInputElement>('radio', { name: 'Office server' });
  expect(local.checked).toBe(true);
  expect(office.checked).toBe(false);
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByRole('link', { name: /manage/i })).toBeNull();
  await user.click(office);
  expect(bridge.workspaces.connect).toHaveBeenCalledExactlyOnceWith('office');
  expect(screen.getByRole('status').textContent).toBe(
    'Connecting to Office server… Still using Local.',
  );
  expect(local.matches(':disabled')).toBe(true);
  expect(office.matches(':disabled')).toBe(true);
  expect(local.checked).toBe(true);
  await user.click(local);
  expect(bridge.workspaces.connect).toHaveBeenCalledTimes(1);
  await act(async () => complete());
  await screen.findByText('Current machine: Office server.');
  expect(trigger.closest('details')?.open).toBe(false);
  expect(document.activeElement).toBe(trigger);
  await user.click(trigger);
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Office server' }).checked).toBe(true);
});

it('renders a pending connection while retaining the loaded machine', async () => {
  desktop({ pendingId: 'office' });
  const { container } = renderUi(<WorkspaceSelector />);
  await screen.findByText('Connecting to Office server… Still using Local.');
  expect(markup(container)).toMatchSnapshot();
  fireEvent.click(screen.getByRole('button', { name: 'Switch machine' }));
  for (const radio of screen.getAllByRole('radio')) expect(radio.matches(':disabled')).toBe(true);
});

it.each(['rejected', 'reported'] as const)(
  'retains the loaded computer after a %s connection failure and restores focus on Escape',
  async (failure) => {
    const bridge = desktop();
    const failed = { ...(await bridge.workspaces.state()), error: 'Office is offline.' };
    if (failure === 'rejected')
      vi.mocked(bridge.workspaces.connect).mockRejectedValue(new Error(failed.error));
    else
      vi.mocked(bridge.workspaces.connect).mockImplementation(async () => {
        vi.mocked(bridge.workspaces.state).mockResolvedValue(failed);
        return failed;
      });
    const user = userEvent.setup();
    renderUi(<WorkspaceSelector />);
    await screen.findByText('Current machine: Local.');
    const trigger = screen.getByRole('button', { name: 'Switch machine' });
    await user.click(trigger);
    const office = screen.getByRole<HTMLInputElement>('radio', { name: 'Office server' });
    await user.click(office);
    expect((await screen.findByRole('alert')).textContent).toBe('Office is offline.');
    await waitFor(() => expect(office.matches(':disabled')).toBe(false));
    expect(trigger.closest('details')?.open).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Local' }).checked).toBe(true);
    expect(office.checked).toBe(false);
    expect(screen.getByRole('status').textContent).toBe('Connection failed. Still using Local.');
    office.focus();
    await user.keyboard('{Escape}');
    expect(trigger.closest('details')?.open).toBe(false);
    expect(document.activeElement).toBe(trigger);
  },
);

it('renders workspace discovery failure with retry', async () => {
  const bridge = desktop();
  vi.mocked(bridge.workspaces.state).mockRejectedValue(new Error('Desktop service unavailable.'));
  const { container } = renderUi(<WorkspaceSelector />);
  await screen.findByRole('alert');
  expect(markup(container)).toMatchSnapshot();
  vi.mocked(bridge.workspaces.state).mockResolvedValue({
    targets: [{ id: 'local', name: 'Local' }],
    loadedId: 'local',
    pendingId: null,
    local: true,
    error: null,
  });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Switch machine' }));
  await user.click(screen.getByRole('button', { name: 'Retry workspace list' }));
  await screen.findByRole('radio', { name: 'Local' });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(bridge.workspaces.state).toHaveBeenCalledTimes(2);
});
