import { vi } from 'vitest';

import type {
  DesktopBridge,
  RemotePreferences,
  WorkspaceState,
} from '../../../src/shared/desktop.ts';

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
  const preferences: RemotePreferences = {
    activeId: 'local',
    remotes: [{ id: 'office', name: 'Office server', origin: 'https://office.example.ts.net' }],
  };
  const bridge: DesktopBridge = {
    platform: 'linux',
    sandboxed: true,
    contextIsolated: true,
    workspaces: {
      state: vi.fn(async () => state),
      connect: vi.fn(async () => state),
    },
    connections: {
      list: vi.fn(async () => preferences),
      save: vi.fn(async () => preferences),
      remove: vi.fn(async () => preferences),
    },
  };
  Object.defineProperty(window, 'desktop', { configurable: true, value: bridge });
  return bridge;
}
