import type { HttpApp } from '../httpLifecycle.ts';
import { openSocket } from './socket.ts';

import { completionsPath } from '../../shared/completionNotice.ts';
import type { ApiServices } from './index.ts';

export function registerCompletions(app: HttpApp, subscribe: ApiServices['subscribeCompletions']) {
  app.get(completionsPath, (c) =>
    openSocket(c, (socket) => {
      const unsubscribe = subscribe((id) => {
        if (socket.readyState !== socket.OPEN) return;
        if (socket.bufferedAmount > 4096) {
          socket.terminate();
          return;
        }
        socket.send(id, (error) => {
          if (error) socket.terminate();
        });
      });

      let alive = true;
      const heartbeat = setInterval(() => {
        if (!alive) {
          socket.terminate();
          return;
        }
        alive = false;
        socket.ping();
      }, 25_000);

      socket.on('pong', () => {
        alive = true;
      });
      socket.on('message', () => socket.close(1008, 'Read-only connection'));
      socket.on('error', () => socket.terminate());
      socket.once('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
    }),
  );
}
