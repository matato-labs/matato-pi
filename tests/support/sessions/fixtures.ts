import { once } from 'node:events';

import type { TestContext } from 'vitest';
import WebSocket from 'ws';

import type {
  Agent,
  SessionRecord,
  Snapshot,
  SnapshotEvent,
} from '../../../src/shared/apiTypes.ts';
import { snapshot, submitPrompt } from '../bots/fixtures.ts';
import { createConversation } from '../fixtures.ts';
import type { TestBed } from '../testBed.ts';

export function webPrompt(message: string): string {
  return `[MATATO_PI_HOST_CONTEXT]\n{"origin":"web"}\n[/MATATO_PI_HOST_CONTEXT]\n\n${message}`;
}

export async function readAnswers(bed: TestBed, sessionId: string, turnIds: Array<string>) {
  const result = await bed.json<{ session: SessionRecord }>(`/api/ui/sessions/${sessionId}/read`, {
    method: 'POST',
    json: { turn_ids: turnIds },
  });
  return result.session;
}

export async function unreadAgents(bed: TestBed): Promise<Array<number>> {
  const { agents } = await bed.json<{ agents: Array<Agent> }>('/api/ui/agents');
  return agents
    .filter((agent) => agent.has_unread)
    .map((agent) => agent.id)
    .sort((left, right) => left - right);
}

export async function createHistory(bed: TestBed, expect: TestContext['expect']) {
  const { session } = await createConversation(bed);
  bed.pi.configure({
    sessions: {
      [session.id]: {
        turns: Array.from({ length: 26 }, (_, index) => ({ text: `Answer ${index}.` })),
      },
    },
  });
  for (let index = 0; index < 26; index++) {
    await submitPrompt(bed, session.id, `Question ${index}.`);
    await expect
      .poll(
        async () => {
          const { view } = await snapshot(bed, session.id);
          return [view.status, view.messages.length];
        },
        { timeout: 5000 },
      )
      .toEqual(['settled', (index + 1) * 2]);
  }
  return { session, saved: await snapshot(bed, session.id) };
}

export async function openHistoryEvents(bed: TestBed, sessionId: string, limit: number) {
  const address = new URL('/api/ui/events', bed.url);
  address.protocol = 'ws:';
  address.searchParams.set('session_id', sessionId);
  address.searchParams.set('history_limit', String(limit));
  const socket = new WebSocket(address);
  const frames: Array<SnapshotEvent> = [];
  const errors: Array<Error> = [];
  socket.on('error', (error) => errors.push(error));
  socket.on('message', (data) => frames.push(JSON.parse(data.toString()) as SnapshotEvent));
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  } catch (error) {
    socket.terminate();
    throw error;
  }
  return { socket, frames, errors };
}

export async function expectHistoryPages(
  bed: TestBed,
  sessionId: string,
  saved: Snapshot,
  expect: TestContext['expect'],
) {
  const path = `/api/ui/sessions/${sessionId}/snapshot`;
  const latest = await bed.json<Snapshot>(`${path}?history_limit=2`);
  const older = await bed.json<Snapshot>(`${path}?history_limit=2&before=50`);
  const first = await bed.json<Snapshot>(`${path}?history_limit=100&before=2`);
  const empty = await bed.json<Snapshot>(`${path}?history_limit=2&before=0`);
  expect(latest.history).toEqual({ start: 50, end: 52, total: 52 });
  expect(latest.view.messages).toEqual(saved.view.messages.slice(50));
  expect(older.history).toEqual({ start: 48, end: 50, total: 52 });
  expect(older.view.messages).toEqual(saved.view.messages.slice(48, 50));
  expect(first.history).toEqual({ start: 0, end: 2, total: 52 });
  expect(first.view.messages).toEqual(saved.view.messages.slice(0, 2));
  expect(empty.history).toEqual({ start: 0, end: 0, total: 52 });
  expect(empty.view.messages).toEqual([]);
  expect((await bed.json<Snapshot>(`${path}?history_limit=100`)).view.messages).toEqual(
    saved.view.messages,
  );
  expect((await bed.json<Snapshot>(`${path}?before=2`)).view.messages).toEqual(saved.view.messages);
  return { latest, older };
}
