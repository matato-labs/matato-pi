import type { RawData, WebSocket } from 'ws';
import { onTestFinished, vi } from 'vitest';

import type { SnapshotEvent } from '../src/shared/apiTypes.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';
import { apiFixture } from './apiFixture.ts';

export async function historyFixture(count = 125, content = 'Message') {
  const fixture = await apiFixture();
  const session = await fixture.sessions.createForAgent(
    fixture.services.agents.create({ name: 'History' }).id,
    { start: false },
  );
  const raw = fixture.sessions.snapshot(session.id);
  raw.view.messages = Array.from({ length: count }, (_, index) => ({
    role: 'user',
    content: `${content} ${index}`,
  }));
  const reads = vi.spyOn(fixture.sessions, 'snapshot').mockReturnValue(raw);

  return { ...fixture, id: session.id, raw, reads, url: `/api/ui/sessions/${session.id}/snapshot` };
}

export function nextFrame(socket: WebSocket, id: string): Promise<SnapshotEvent> {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('Timed out waiting for WS frame')), 3000);
    socket.once('message', (data: RawData) => {
      clearTimeout(deadline);
      try {
        const event = parseSessionEvent(data.toString(), id);
        if (!event) throw new Error('Cross-session frame');
        resolve(event);
      } catch (error) {
        reject(error);
      }
    });
  });
}

export async function openEvents(
  { app, id }: Pick<Awaited<ReturnType<typeof apiFixture>>, 'app'> & { id: string },
  limit?: number,
) {
  let first!: Promise<SnapshotEvent>;
  const socket = await app.injectWS(
    `/api/ui/events?session_id=${id}${limit === undefined ? '' : `&history_limit=${limit}`}`,
    {},
    {
      onInit: (client) => {
        first = nextFrame(client, id);
      },
    },
  );
  onTestFinished(() => {
    socket.terminate();
    for (const client of app.websocketServer.clients) client.terminate();
  });

  return { socket, first };
}
