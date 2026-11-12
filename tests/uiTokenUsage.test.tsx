// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { mockWorkspace, session, sessionView, socketReads, TestSocket } from './uiFixtures.ts';

beforeEach(() => {
  mockWorkspace();
  vi.stubGlobal('innerWidth', 1280);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('omits token usage from bot details even when snapshots and live updates report it', async () => {
  const usage = {
    total_tokens: 123456,
    context_tokens: 42000,
    context_limit: 200000,
    rotation_limit: 100000,
  };
  vi.mocked(socketReads.snapshot).mockResolvedValue({
    sequence: 1,
    view: sessionView({ token_usage: usage }),
    metadata: session,
  });
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: 'Automations' });

  const details = screen.getByRole('complementary', { name: 'Bot details' });

  expect(within(details).queryByText(/token|context estimate|rotation limit/i)).toBeNull();
  expect(within(details).getByRole('heading', { name: 'Automations' })).toBeTruthy();

  act(() => {
    TestSocket.instances[0]!.emit({
      type: 'change',
      session_id: session.id,
      sequence: 2,
      change: { fields: { token_usage: { ...usage, total_tokens: 130000 } } },
    });
  });

  expect(within(details).queryByText(/token|context estimate|rotation limit/i)).toBeNull();
  expect(within(details).queryByText((130000).toLocaleString())).toBeNull();
});
