import { snapshot, submitPrompt } from '../../support/bots/fixtures.ts';
import { test } from '../../support/fixtures.ts';
import {
  createHistory,
  expectHistoryPages,
  openHistoryEvents,
} from '../../support/sessions/fixtures.ts';
import { containsReply } from '../../support/webSocket.ts';

test.concurrent(
  'HTTP and WebSocket history pages preserve absolute cursors and recover current state across restart',
  { timeout: 20_000 },
  async ({ bed, expect }) => {
    // Given real Pi turns that exceed the default fifty-message WebSocket window.
    const { session, saved } = await createHistory(bed, expect);
    expect(saved.view.messages).toHaveLength(52);
    expect(saved.history).toBeUndefined();

    // When HTTP opts into history, cursors are absolute exclusive ends, not turn counts.
    const { latest, older } = await expectHistoryPages(bed, session.id, saved, expect);

    const defaults = await bed.events(session.id);
    expect(await defaults.waitFor((frame) => frame.type === 'snapshot')).toMatchObject({
      history: { start: 2, end: 52, total: 52 },
      view: { messages: saved.view.messages.slice(2) },
    });
    defaults.close();
    const events = await openHistoryEvents(bed, session.id, 2);
    try {
      await expect
        .poll(() => events.frames.find((frame) => frame.type === 'snapshot'))
        .toMatchObject({
          history: latest.history,
          view: { messages: latest.view.messages },
        });
      events.socket.send(JSON.stringify({ type: 'history', request_id: 7, before: 50, limit: 2 }));
      await expect
        .poll(() =>
          events.frames.find((frame) => frame.type === 'history' && frame.request_id === 7),
        )
        .toMatchObject({
          history: older.history,
          view: { messages: older.view.messages },
          request_id: 7,
        });

      // A well-formed out-of-range read reports its request ID without closing the socket.
      events.socket.send(JSON.stringify({ type: 'history', request_id: 8, before: 53, limit: 2 }));
      await expect
        .poll(() => events.frames.find((frame) => frame.type === 'error'))
        .toMatchObject({
          request_id: 8,
          session_id: session.id,
          error: 'Could not read conversation history.',
        });
      events.socket.send(JSON.stringify({ type: 'history', request_id: 9, before: 0, limit: 100 }));
      await expect
        .poll(() =>
          events.frames.find((frame) => frame.type === 'history' && frame.request_id === 9),
        )
        .toMatchObject({
          history: { start: 0, end: 0, total: 52 },
          view: { messages: [] },
        });

      // Then live changes and explicit recovery use current state, not the older page cursor.
      await submitPrompt(bed, session.id, 'A new question after paging.');
      await expect
        .poll(() => events.frames.some((frame) => containsReply(frame, 'Mock Pi response')))
        .toBe(true);
      await expect.poll(async () => (await snapshot(bed, session.id)).view.status).toBe('settled');
      const current = await snapshot(bed, session.id);
      expect(current.view.messages).toHaveLength(54);
      events.socket.send(JSON.stringify({ type: 'snapshot' }));
      await expect
        .poll(() =>
          events.frames.find(
            (frame) => frame.type === 'snapshot' && frame.sequence === current.sequence,
          ),
        )
        .toMatchObject({
          history: { start: 52, end: 54, total: 54 },
          view: { messages: current.view.messages.slice(52) },
        });

      expect(events.errors).toEqual([]);
      await bed.restart();
      expect((await snapshot(bed, session.id)).view.messages).toEqual(current.view.messages);
      const reconnected = await bed.events(session.id);
      const recovered = await reconnected.waitFor((frame) => frame.type === 'snapshot');
      expect(recovered).toMatchObject({
        history: { start: 4, end: 54, total: 54 },
        view: { messages: current.view.messages.slice(4) },
      });
      expect(containsReply(recovered, 'Mock Pi response')).toBe(true);
      expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(27);
    } finally {
      events.socket.terminate();
    }
  },
);
