// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { diagnosticsApi } from '../../../src/ui/diagnosticsApi.ts';
import { DiagnosticsScreen } from '../../../src/ui/screens/diagnostics.tsx';
import { diagnostics } from '../../support/ui/fixtures.ts';
import { markup, renderUi } from '../../support/ui/render.tsx';

it('renders seeded runtime health, workers, metrics and logs', async () => {
  const { container } = renderUi(<DiagnosticsScreen />);
  await screen.findByText('Workspace ready');
  expect(markup(container)).toMatchSnapshot();
});

it('renders empty diagnostics collections', async () => {
  vi.mocked(diagnosticsApi.diagnostics).mockResolvedValue({
    status: 'ok',
    uptime_seconds: 0,
    sessions: { active: 0, total: 0 },
    workers: [],
    logs: [],
  });
  const { container } = renderUi(<DiagnosticsScreen />);
  await screen.findByText('No recent log entries.');
  expect(markup(container)).toMatchSnapshot();
});

it('renders degraded worker health and error logs', async () => {
  vi.mocked(diagnosticsApi.diagnostics).mockResolvedValue({
    ...diagnostics,
    status: 'degraded',
    workers: [{ name: 'telegram', state: 'failed', pending: 2, last_error: 'Token rejected' }],
    logs: [
      { timestamp: '2026-01-15T09:00:00.000Z', level: 'error', message: 'Channel disconnected' },
    ],
  });
  const { container } = renderUi(<DiagnosticsScreen />);
  await screen.findByText('Channel disconnected');
  expect(markup(container)).toMatchSnapshot();
});

it('renders diagnostics request failure', async () => {
  vi.mocked(diagnosticsApi.diagnostics).mockRejectedValue(new Error('Diagnostics unavailable.'));
  const { container } = renderUi(<DiagnosticsScreen />);
  await screen.findByRole('alert');
  expect(markup(container)).toMatchSnapshot();
});
