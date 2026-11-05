// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { DesktopBridge, RemotePreferences } from '../src/shared/desktop.js';
import { ConnectionsSettings } from '../src/ui/screens/connectionsSettings.js';

const preferences: RemotePreferences = {
  activeId: 'local',
  remotes: [{ id: 'office', name: 'Office', origin: 'https://office.example' }],
};
const desktop: DesktopBridge = {
  platform: 'linux',
  sandboxed: true,
  contextIsolated: true,
  workspaces: {
    state: vi.fn(async () => ({
      targets: [],
      loadedId: 'local',
      pendingId: null,
      local: true,
      error: null,
    })),
    connect: vi.fn(async () => ({
      targets: [],
      loadedId: 'local',
      pendingId: null,
      local: true,
      error: null,
    })),
  },
  connections: {
    list: vi.fn(async () => preferences),
    save: vi.fn(async () => preferences),
    remove: vi.fn(async () => preferences),
  },
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal('desktop', desktop);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('recovers a desktop connection draft after remount and clears the saved draft', async () => {
  const first = render(<ConnectionsSettings />);
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Home' } });
  fireEvent.change(screen.getByLabelText('Server URL'), {
    target: { value: 'https://home.example' },
  });
  first.unmount();
  render(<ConnectionsSettings />);
  expect(((await screen.findByLabelText('Name')) as HTMLInputElement).value).toBe('Home');
  expect((screen.getByLabelText('Server URL') as HTMLInputElement).value).toBe(
    'https://home.example',
  );
  expect(screen.getByText('Recovered your unsaved connection draft.')).toBeTruthy();
  const save = screen.getByRole('button', { name: 'Save connection' });
  expect(save.textContent).toContain('Save connection');
  expect(save.classList.contains('min-h-11')).toBe(true);
  fireEvent.click(save);
  await waitFor(() =>
    expect(desktop.connections.save).toHaveBeenCalledWith({
      name: 'Home',
      origin: 'https://home.example',
    }),
  );
  await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(''));
  expect(Object.keys(localStorage).filter((key) => key.includes('desktop-connection:new'))).toEqual(
    [],
  );
});

it('discards a cancelled edit and preserves the desktop connection ID on save', async () => {
  render(<ConnectionsSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Office' }));
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Office updated' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel edit' }));
  fireEvent.click(screen.getByRole('button', { name: 'Edit Office' }));
  expect(((await screen.findByLabelText('Name')) as HTMLInputElement).value).toBe('Office');
  expect(screen.queryByText('Recovered your unsaved connection draft.')).toBeNull();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Office updated' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save connection' }));
  await waitFor(() =>
    expect(desktop.connections.save).toHaveBeenCalledWith({
      id: 'office',
      name: 'Office updated',
      origin: 'https://office.example',
    }),
  );
  expect(
    Object.keys(localStorage).filter((key) => key.includes('desktop-connection:office')),
  ).toEqual([]);
});

it('locks connection fields while saving and clears only after a successful save', async () => {
  let finishSave!: (value: RemotePreferences) => void;
  vi.mocked(desktop.connections.save).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishSave = resolve;
      }),
  );
  render(<ConnectionsSettings />);
  const name = (await screen.findByLabelText('Name')) as HTMLInputElement;
  const origin = screen.getByLabelText('Server URL') as HTMLInputElement;
  fireEvent.change(name, { target: { value: 'Home' } });
  fireEvent.change(origin, { target: { value: 'https://home.example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save connection' }));

  expect(name.disabled).toBe(true);
  expect(origin.disabled).toBe(true);
  expect(name.value).toBe('Home');
  expect(origin.value).toBe('https://home.example');
  expect(Object.values(localStorage).join('')).toContain('Home');
  expect(desktop.connections.save).toHaveBeenCalledExactlyOnceWith({
    name: 'Home',
    origin: 'https://home.example',
  });

  await act(async () => finishSave(preferences));
  await waitFor(() => expect(name.disabled).toBe(false));
  expect(name.value).toBe('');
  expect(origin.value).toBe('');
  expect(Object.keys(localStorage).filter((key) => key.includes('desktop-connection:new'))).toEqual(
    [],
  );
});

it('uses a visible 44px destructive confirmation before deleting a connection', async () => {
  render(<ConnectionsSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Office' }));
  expect(desktop.connections.remove).not.toHaveBeenCalled();
  const confirm = screen.getByRole('button', { name: 'Confirm delete Office' });
  expect(confirm.textContent).toContain('Delete connection');
  expect(confirm.classList.contains('min-h-11')).toBe(true);
  fireEvent.click(confirm);
  await waitFor(() => expect(desktop.connections.remove).toHaveBeenCalledWith('office'));
});
