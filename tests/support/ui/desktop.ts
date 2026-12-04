import { vi } from 'vitest';

import type { DesktopBridge, WorkspaceState } from '../../../src/shared/desktop.ts';

export function desktop(overrides: Partial<WorkspaceState> = {}) {
  const state: WorkspaceState = {
    targets: [
      { id: 'local', name: 'Local' },
      { id: 'office', name: 'Office server' },
    ],
    loadedId: 'local',
    pendingId: null,
    local: true,
    error: null,
    ...overrides,
  };
  const bridge: DesktopBridge = {
    platform: 'linux',
    sandboxed: true,
    contextIsolated: true,
    workspaces: {
      state: vi.fn(async () => state),
      openSetup: vi.fn(async () => {}),
      connect: vi.fn(async () => state),
    },
  };
  Object.defineProperty(window, 'desktop', { configurable: true, value: bridge });
  return bridge;
}
