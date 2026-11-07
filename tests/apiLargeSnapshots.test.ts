import { expect, test, vi } from 'vitest';

import { createSnapshots, sendSnapshot } from '../src/server/api/events.ts';
import { apiFixture } from './apiFixture.ts';

const wireLimit = 8 * 1024 * 1024;

test('oversized views use bounded invalidations, but a full wire queue still closes the consumer', async () => {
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

  expect(JSON.parse(frames[0]!)).toEqual({ type: 'resync', sequence: 0, session_id: session.id });
  expect(Buffer.byteLength(frames[0]!)).toBeLessThan(128);
  expect(socket.close).not.toHaveBeenCalled();
  expect(socket.terminate).not.toHaveBeenCalled();

  socket.bufferedAmount = wireLimit;
  await sendSnapshot(socket, { ...snapshot, type: 'change', session_id: session.id });

  expect(frames).toHaveLength(1);
  expect(socket.close).toHaveBeenCalledWith(1013, 'Reconnect to resynchronize');
  expect(socket.terminate).toHaveBeenCalledOnce();
});

test('resynchronization prefers retained editor and title hints over older API hints', async () => {
  const { sessions, services } = await apiFixture();
  const session = await sessions.createForAgent(
    services.agents.create({ name: 'Snapshot fixture' }).id,
    {
      start: false,
    },
  );
  const snapshots = createSnapshots(sessions);

  snapshots.update({
    sessionId: session.id,
    sequence: 1,
    update: {
      type: 'hint',
      event: {
        type: 'extension_ui_request',
        id: 'oldEditor',
        method: 'set_editor_text',
        text: 'Old draft',
      },
    },
  });
  snapshots.update({
    sessionId: session.id,
    sequence: 2,
    update: {
      type: 'hint',
      event: {
        type: 'extension_ui_request',
        id: 'oldTitle',
        method: 'setTitle',
        title: 'Old title',
      },
    },
  });

  const retained = sessions.snapshot(session.id);

  retained.sequence = 160;
  retained.view.editor_text = { id: '159:latestEditor', text: 'Retained draft' };
  retained.view.title = 'Retained title';
  vi.spyOn(sessions, 'snapshot').mockReturnValue(retained);
  snapshots.update({ sessionId: session.id, sequence: 160, update: { type: 'resync' } });

  expect(snapshots.get(session.id)).toMatchObject({
    sequence: 160,
    view: { editor_text: retained.view.editor_text, title: 'Retained title' },
  });
  expect(snapshots.get(session.id).view.editor_text?.id).toBe('159:latestEditor');
});
