// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { App } from '../src/ui/App.tsx';
import { api } from '../src/ui/api.ts';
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

function mount() {
  render(
    <MemoryRouter initialEntries={['/sessions/chat']}>
      <App />
    </MemoryRouter>,
  );
}

it('shows reported totals, context, and rotation limits and updates from the live session', async () => {
  const usage = {
    total_tokens: 123456,
    context_tokens: 42000,
    context_limit: 200000,
    rotation_limit: 100000,
  };
  vi.mocked(socketReads.snapshot).mockImplementation(async (id) => ({
    sequence: 1,
    view: sessionView(id === session.id ? { token_usage: usage } : {}),
    metadata: id === session.id ? session : { ...session, id, agent_id: 2 },
  }));
  mount();

  const section = await screen.findByRole('region', { name: 'Token usage' });

  expect(within(section).getByText('Current Pi session')).toBeTruthy();
  expect(within(section).getByText(usage.total_tokens.toLocaleString())).toBeTruthy();
  expect(
    within(section).getByText(
      `${usage.context_tokens.toLocaleString()} / ${usage.context_limit.toLocaleString()}`,
    ),
  ).toBeTruthy();
  expect(within(section).getByText(usage.rotation_limit.toLocaleString())).toBeTruthy();
  expect(api.snapshot).not.toHaveBeenCalled();
  expect(socketReads.snapshot).toHaveBeenCalledTimes(1);
  expect(TestSocket.instances).toHaveLength(1);

  act(() => {
    TestSocket.instances[0]!.emit({
      type: 'change',
      session_id: session.id,
      sequence: 2,
      change: {
        fields: {
          token_usage: {
            total_tokens: 130000,
            context_tokens: 50000,
            context_limit: 128000,
            rotation_limit: 64000,
          },
        },
      },
    });
  });

  expect(await within(section).findByText((130000).toLocaleString())).toBeTruthy();
  expect(within(section).queryByText(usage.total_tokens.toLocaleString())).toBeNull();
  expect(
    within(section).getByText(`${(50000).toLocaleString()} / ${(128000).toLocaleString()}`),
  ).toBeTruthy();
  expect(within(section).getByText((64000).toLocaleString())).toBeTruthy();

  fireEvent.click(screen.getByRole('link', { name: 'Other Agent' }));
  await screen.findByRole('heading', { level: 3, name: 'Other Agent' });
  expect(screen.queryByRole('region', { name: 'Token usage' })).toBeNull();
});

it('keeps zero usage visible and does not invent unknown model limits', async () => {
  vi.mocked(socketReads.snapshot).mockResolvedValue({
    sequence: 1,
    view: sessionView({
      token_usage: {
        total_tokens: 0,
        context_tokens: 0,
        context_limit: null,
        rotation_limit: null,
      },
    }),
    metadata: session,
  });
  mount();

  const section = await screen.findByRole('region', { name: 'Token usage' });

  expect(within(section).getAllByText('0')).toHaveLength(2);
  expect(within(section).getByText('Unknown')).toBeTruthy();
  expect(section.textContent).not.toContain('/');
});

it('omits token usage when the session has no usage data', async () => {
  mount();
  await screen.findByRole('textbox', { name: 'Message' });

  expect(screen.queryByRole('region', { name: 'Token usage' })).toBeNull();
});
