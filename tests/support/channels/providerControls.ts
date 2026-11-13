import type { ServerResponse } from 'node:http';

import type { HeldProviderRequest, ProviderRequest } from './providerTypes.ts';

interface PendingResponse {
  provider: ProviderRequest['provider'];
  path: string;
  received(request: ProviderRequest): void;
  aborted(): void;
  ready: Promise<void>;
  release(): void;
  response?: ServerResponse;
}

export function createProviderControls() {
  const queued: Array<PendingResponse> = [];
  const pending = new Set<PendingResponse>();

  return {
    holdNext(provider: ProviderRequest['provider'], path: string): HeldProviderRequest {
      let received: PendingResponse['received'] = () => {};
      let aborted = () => {};
      let release = () => {};
      const control = {
        received: new Promise<ProviderRequest>((resolve) => {
          received = resolve;
        }),
        aborted: new Promise<void>((resolve) => {
          aborted = resolve;
        }),
        release: () => release(),
      };
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      const hold = { provider, path, received, aborted, ready, release };

      queued.push(hold);
      pending.add(hold);

      return control;
    },

    async wait(request: ProviderRequest, response: ServerResponse): Promise<void> {
      const index = queued.findIndex(
        (hold) => hold.provider === request.provider && hold.path === request.path,
      );

      if (index === -1) return;

      const hold = queued.splice(index, 1)[0];
      const closed = () => {
        if (!response.writableFinished) hold.aborted();
        hold.release();
      };

      hold.response = response;
      response.once('close', closed);
      hold.received(request);

      try {
        await hold.ready;
      } finally {
        response.removeListener('close', closed);
        pending.delete(hold);
      }
    },

    close(): void {
      for (const hold of pending) {
        hold.response?.destroy();
        hold.release();
      }
      queued.length = 0;
      pending.clear();
    },
  };
}
