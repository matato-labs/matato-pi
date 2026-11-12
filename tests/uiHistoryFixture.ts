import { act, renderHook } from '@testing-library/react';
import { vi } from 'vitest';

import type { Snapshot } from '../src/shared/apiTypes.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { sessionView, socketReads, TestSocket } from './uiFixtures.ts';

export function historyPage(
  start: number,
  end: number,
  sequence = 10,
  { total = end, label = 'chat' }: { total?: number; label?: string } = {},
): Snapshot {
  return {
    sequence,
    history: { start, end, total },
    view: sessionView({
      title: label,
      messages: Array.from({ length: end - start }, (_, index) => ({
        role: 'user',
        content: `${label}:${start + index}`,
      })),
    }),
  };
}

export function pendingPage() {
  let resolve!: (value: Snapshot) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Snapshot>((done, fail) => {
    resolve = done;
    reject = fail;
  });

  return { promise, resolve, reject };
}

export async function pendingHistory() {
  const older = pendingPage();
  const reads = vi
    .spyOn(socketReads, 'snapshot')
    .mockResolvedValueOnce(historyPage(50, 100))
    .mockReturnValueOnce(older.promise);
  const hook = renderHook(({ id }) => useSession(id), { initialProps: { id: 'chat' } });
  await act(async () => {});

  return { ...hook, older, reads, socket: TestSocket.instances[0]! };
}
