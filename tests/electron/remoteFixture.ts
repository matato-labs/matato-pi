import type { BrowserContext } from '@playwright/test';
import WebSocket from 'ws';

import { join, resolve } from 'node:path';

import { createPi } from '../../src/pi/index.ts';
import { startApplication } from '../../src/server/bootstrap.ts';
import { createSecretStoreFixture } from '../secretStoreFixture.ts';

export async function remoteFixture(directory: string, name: string) {
  const origin = `https://${name.toLowerCase()}.example.ts.net`;
  const backend = await startApplication({
    dataDirectory: directory,
    sessionDirectory: join(directory, 'sessions'),
    port: 0,
    externalOrigin: origin,
    secretStore: createSecretStoreFixture(),
    telemetryEndpoint: '',
    startWorkers: false,
    pi: createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/fixtures/piRpc.mjs')],
      workingDirectory: directory,
    }),
  });
  backend.services.sessions.start();
  backend.services.agents.create({ name: `${name} Agent` });
  const sockets = new Set<WebSocket>();
  let events = 0;

  async function route(context: BrowserContext) {
    // Test transport maps private HTTPS origins to isolated real backends, without TLS exceptions.
    await context.route(`${origin}/**`, async (request) => {
      const url = new URL(request.request().url());
      const headers = await request.request().allHeaders();
      headers.host = new URL(backend.url).host;
      const response = await request.fetch({
        url: `${backend.url}${url.pathname}${url.search}`,
        headers,
      });
      await request.fulfill({ response });
    });
    await context.routeWebSocket(`${origin.replace('https:', 'wss:')}/**`, (socket) => {
      const url = new URL(socket.url());
      const upstream = new WebSocket(
        `${backend.url.replace('http:', 'ws:')}${url.pathname}${url.search}`,
      );
      sockets.add(upstream);
      upstream.on('message', (message) => {
        events++;
        socket.send(message.toString());
      });
      upstream.on('error', () => {
        void socket.close();
      });
      upstream.on('close', () => {
        sockets.delete(upstream);
        void socket.close();
      });
      socket.onClose(() => upstream.close());
    });
  }

  return {
    backend,
    origin,
    route,
    events: () => events,
    close: async () => {
      for (const socket of sockets) socket.terminate();
      await backend.close();
    },
  };
}
