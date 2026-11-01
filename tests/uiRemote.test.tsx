// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RemoteConnections } from '../src/desktop/remoteConnections.js';
import type { RemoteManagerBridge, RemoteState } from '../src/desktop/remoteContract.js';
import { RemoteSettings } from '../src/desktop/remote/remoteSettings.js';

let directory: string;
let registry: RemoteConnections;
let loadedId: string | null;
let connectionError: string | null;

function state(): RemoteState {
  return {
    ...registry.value,
    loadedId,
    pendingId: null,
    localRunning: false,
    error: connectionError,
  };
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'piRemoteUi'));
  registry = new RemoteConnections(join(directory, 'connections.json'));
  await registry.load();
  loadedId = null;
  connectionError = null;
  const bridge: RemoteManagerBridge = {
    state: async () => state(),
    save: async (input) => {
      await registry.save(input);
      return state();
    },
    remove: async (id) => {
      await registry.remove(id);
      return state();
    },
    connect: async (id) => {
      await registry.select(id);
      loadedId = id;
      return state();
    },
  };
  vi.stubGlobal('remoteManager', bridge);
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

function fillConnection(name: string, origin: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Server URL'), { target: { value: origin } });
  fireEvent.click(screen.getByRole('button', { name: 'Save connection' }));
}

it('saves named remotes without switching and retains them across registry reload', async () => {
  render(<RemoteSettings />);
  await screen.findByText('No remote connections. Add a named server below.');
  fillConnection('Office', 'https://office.example.ts.net/');
  await screen.findByText('Office');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save connection' }).hasAttribute('disabled')).toBe(
      false,
    ),
  );
  fillConnection('Home', 'https://home.example.ts.net');
  await screen.findByText('Home');

  const reloaded = await new RemoteConnections(join(directory, 'connections.json')).load();
  expect(reloaded.activeId).toBe('local');
  expect(reloaded.remotes.map(({ name, origin }) => ({ name, origin }))).toEqual([
    { name: 'Office', origin: 'https://office.example.ts.net' },
    { name: 'Home', origin: 'https://home.example.ts.net' },
  ]);
});

it('selects a remote explicitly and protects it until switching to Local', async () => {
  await registry.save({ name: 'Office', origin: 'https://office.example' });
  render(<RemoteSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Connect to Office' }));
  await screen.findByText('Execution: Office');
  expect(screen.getByRole('button', { name: 'Delete Office' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Use Local' }));
  await screen.findByText('Execution: Local');
  fireEvent.click(screen.getByRole('button', { name: 'Delete Office' }));
  await screen.findByText('Connection deleted.');
  expect(registry.value.remotes).toEqual([]);
});

it('edits a profile without changing its stable ID and preserves invalid input', async () => {
  await registry.save({ name: 'Office', origin: 'https://office.example' });
  const id = registry.value.remotes[0].id;
  render(<RemoteSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Office' }));
  fillConnection('Renamed', 'http://office.example');
  await screen.findByRole('alert');
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Renamed');
  expect(registry.value.remotes[0].name).toBe('Office');
  fillConnection('Renamed', 'https://renamed.example');
  await screen.findByText('Connection saved.');
  expect(registry.value.remotes[0]).toMatchObject({
    id,
    name: 'Renamed',
    origin: 'https://renamed.example',
  });
});

it('saves and removes profiles while keeping the offline connection error visible', async () => {
  await registry.save({ name: 'Office', origin: 'https://office.example' });
  await registry.select(registry.value.remotes[0].id);
  connectionError = 'Could not connect to Office.';
  render(<RemoteSettings />);
  await screen.findByText(connectionError);

  fillConnection('Home', 'https://home.example');
  await screen.findByText('Connection saved.');
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Server URL') as HTMLInputElement).value).toBe('');
  expect(screen.getByRole('alert').textContent).toBe(connectionError);
  expect(registry.value.remotes.map(({ name }) => name)).toEqual(['Office', 'Home']);

  fireEvent.click(screen.getByRole('button', { name: 'Delete Home' }));
  await screen.findByText('Connection deleted.');
  expect(screen.queryByRole('button', { name: 'Delete Home' })).toBeNull();
  expect(screen.getByRole('alert').textContent).toBe(connectionError);
  expect(registry.value.remotes.map(({ name }) => name)).toEqual(['Office']);
});

it('shows offline recovery with Local available instead of switching automatically', async () => {
  const offline: RemoteState = {
    ...state(),
    activeId: 'office',
    error: 'Could not connect to Office.',
  };
  const connect = vi.fn(async () => offline);
  vi.stubGlobal('remoteManager', { state: async () => offline, connect });
  render(<RemoteSettings />);
  await screen.findByText('Could not connect to Office.');
  expect(connect).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Use Local' }).hasAttribute('disabled')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Use Local' }));
  await waitFor(() => expect(connect).toHaveBeenCalledWith('local'));
  expect(screen.getByRole('alert').textContent).toBe(offline.error);
  expect(screen.queryByText('Connection saved.')).toBeNull();
});
