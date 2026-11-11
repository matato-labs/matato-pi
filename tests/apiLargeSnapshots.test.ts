import { expect, test, vi } from 'vitest';

import { createSnapshots, sendSnapshot } from '../src/server/api/events.ts';
import { apiFixture } from './apiFixture.ts';

const wireLimit = 8 * 1024 * 1024;

test('oversized individual values send terminal read errors, but a full wire queue still closes the consumer', async () => {
  const { sessions, services } = await apiFixture();
  const session = await sessions.createForAgent(
    services.agents.create({ name: 'Snapshot fixture' }).id,
    {
      start: false,
    },
  );
  const snapshot = createSnapshots(sessions).get(session.id);

  snapshot.view.messages = [{ role: 'assistant', content: 'x'.repeat(wireLimit + 1) }];

  const frames: Array<string> = [];
  const socket = {
    readyState: 1,
    bufferedAmount: wireLimit - 1024,
    send: vi.fn((data: string, callback: (error?: Error) => void) => {
      frames.push(data);
      callback();
    }),
    close: vi.fn(),
    terminate: vi.fn(),
  };

  await sendSnapshot(socket, { ...snapshot, type: 'snapshot', session_id: session.id });

  expect(JSON.parse(frames[0]!)).toEqual({
    type: 'error',
    sequence: 0,
    session_id: session.id,
    error: 'A conversation value exceeds the 8 MiB WebSocket limit.',
  });
  expect(Buffer.byteLength(frames[0]!)).toBeLessThan(256);
  expect(socket.close).not.toHaveBeenCalled();
  expect(socket.terminate).not.toHaveBeenCalled();

  socket.bufferedAmount = wireLimit;
  await sendSnapshot(socket, {
    type: 'change',
    sequence: 1,
    change: { fields: { title: 'Live' } },
    session_id: session.id,
  });

  expect(frames).toHaveLength(1);
  expect(socket.close).toHaveBeenCalledWith(1013, 'Reconnect to resynchronize');
  expect(socket.terminate).toHaveBeenCalledOnce();
});

test('resynchronization preserves retained editor and title hints', async () => {
  const { sessions, services } = await apiFixture();
  const session = await sessions.createForAgent(
    services.agents.create({ name: 'Snapshot fixture' }).id,
    {
      start: false,
    },
  );
  const snapshots = createSnapshots(sessions);

  const retained = sessions.snapshot(session.id);

  retained.sequence = 160;
  retained.view.editor_text = { id: '159:latestEditor', text: 'Retained draft' };
  retained.view.title = 'Retained title';
  vi.spyOn(sessions, 'snapshot').mockReturnValue(retained);

  expect(snapshots.get(session.id)).toMatchObject({
    sequence: 160,
    view: { editor_text: retained.view.editor_text, title: 'Retained title' },
  });
  expect(snapshots.get(session.id).view.editor_text?.id).toBe('159:latestEditor');
});
