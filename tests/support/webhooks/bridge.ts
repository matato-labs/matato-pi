import type { MockRequest } from '../pi/scenario.ts';
import type { TestBed } from '../testBed.ts';

export function internalRequest(suffix = '', overrides: Partial<MockRequest> = {}): MockRequest {
  return { path: `/api/internal/webhooks${suffix}`, ...overrides };
}

export function configureBridge(bed: TestBed, requests: Record<string, Array<MockRequest>>): void {
  bed.pi.configure({
    sessions: Object.fromEntries(
      Object.entries(requests).map(([id, calls]) => [
        id,
        { turns: [{ text: 'Webhook management complete.', requests: calls }] },
      ]),
    ),
  });
}
