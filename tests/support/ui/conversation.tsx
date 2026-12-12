import { act } from '@testing-library/react';
import { vi } from 'vitest';

import type { SessionView } from '../../../src/ui/apiTypes.ts';
import { Conversation } from '../../../src/ui/screens/conversation.tsx';
import { snapshot, view } from './fixtures.ts';
import { renderUi } from './render.tsx';
import { controlSession } from './socket.ts';

export function mountConversation(current: SessionView = view()) {
  const sockets = controlSession();
  const rendered = renderUi(<Conversation id="trip" onMetadata={() => {}} />);
  const socket = sockets[0]!;
  act(() => socket.emit({ type: 'snapshot', ...snapshot({ view: current }) }));
  return { rendered, sockets };
}

export function openConversation(current?: SessionView) {
  return mountConversation(current).sockets[0]!;
}

export function pendingResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  const request = vi.fn<typeof fetch>().mockReturnValue(promise);
  vi.stubGlobal('fetch', request);
  return { request, resolve };
}
