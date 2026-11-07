// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { diagnosticsApi as api, type Diagnostics } from '../src/ui/diagnosticsApi.ts';
import { mockWorkspace } from './uiFixtures.ts';

const diagnostics: Diagnostics = {
  status: 'healthy',
  uptime_seconds: 60,
  sessions: { active: 0, total: 2 },
  workers: [],
  logs: [],
  metrics: [{ name: 'Request duration', value: 1.23456789, unit: 'ms' }],
};

beforeEach(() => {
  mockWorkspace();
  vi.spyOn(api, 'diagnostics').mockResolvedValue(diagnostics);
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-05T12:00:00Z'));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <App />
    </MemoryRouter>,
  );
}

it('formats metric precision and identifies when the displayed values were loaded', async () => {
  mount();
  await screen.findByText('healthy');
  expect(screen.getByText('1.235 ms')).toBeTruthy();
  expect(screen.getByText(/Diagnostics loaded/)).toBeTruthy();
  expect(document.querySelector('time')?.getAttribute('datetime')).toBe('2026-11-05T12:00:00.000Z');
});

it('marks retained values stale after a refresh failure and confirms successful recovery', async () => {
  mount();
  await screen.findByText('healthy');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Live updates every 5 seconds' }));
  vi.mocked(api.diagnostics).mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText(/Displayed values may be out of date/);
  expect(screen.getByText('healthy')).toBeTruthy();
  expect(document.querySelector('time')?.getAttribute('datetime')).toBe('2026-11-05T12:00:00.000Z');
  vi.mocked(Date.now).mockReturnValue(Date.parse('2026-11-05T12:01:00Z'));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText(/Diagnostics refreshed/);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.querySelector('time')?.getAttribute('datetime')).toBe('2026-11-05T12:01:00.000Z');
});
