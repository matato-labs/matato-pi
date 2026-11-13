import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';

export const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);

interface AssetOptions {
  data?: Buffer;
  status?: number;
  headers?: Record<string, string>;
  chunked?: boolean;
  declaredBytes?: number;
  hold?: 'headers' | 'body';
  socketMismatch?: boolean;
}

interface TransportRequest {
  path: string;
  method: string;
  servername: string | false | null;
  acceptEncoding: string | undefined;
  aborted: boolean;
  closed: boolean;
}

function send(response: ServerResponse, asset: AssetOptions, release: boolean): void {
  const data = asset.data ?? png;

  if (asset.hold === 'headers' && !release) return;
  if (!response.headersSent) {
    response.writeHead(asset.status ?? 200, {
      'content-type': 'application/x-provider-lie',
      ...(asset.chunked ? {} : { 'content-length': asset.declaredBytes ?? data.length }),
      ...asset.headers,
    });
  }
  if (asset.hold === 'body' && !release) {
    response.write(data.subarray(0, 8));
    return;
  }
  response.end(asset.hold === 'body' ? data.subarray(8) : data);
}

interface TransportState {
  requests: Array<TransportRequest>;
  assets: Map<string, AssetOptions>;
  held: Map<string, { response: ServerResponse; asset: AssetOptions }>;
  dnsMode: 'public' | 'mixed' | 'private';
}

function handle(state: TransportState, request: IncomingMessage, response: ServerResponse): void {
  const path = new URL(request.url ?? '/', 'https://localhost').pathname;

  if (path === '/dns') {
    response.end(JSON.stringify(state.dnsMode));
    return;
  }
  const record: TransportRequest = {
    path,
    method: request.method ?? 'GET',
    servername: (request.socket as TLSSocket).servername,
    acceptEncoding: request.headers['accept-encoding'],
    aborted: false,
    closed: false,
  };

  state.requests.push(record);
  response.on('close', () => {
    record.closed = true;
    record.aborted = !response.writableFinished;
    state.held.delete(path);
  });
  if (path.endsWith('/getFile')) {
    void telegramMetadata(request, response, state.assets).catch(() => response.destroy());
    return;
  }
  const asset = state.assets.get(path);

  if (!asset) {
    response.writeHead(404).end();
    return;
  }
  if (asset.hold) state.held.set(path, { response, asset });
  send(response, asset, false);
}

export async function createTransportServer() {
  const state: TransportState = {
    requests: [],
    assets: new Map(),
    held: new Map(),
    dnsMode: 'public',
  };
  const { requests, assets, held } = state;
  let nextId = 700;
  // These static TLS credentials belong only to the loopback test provider, not a public provider.
  const server = createServer(
    {
      key: readFileSync(new URL('./serverKey.pem', import.meta.url)),
      cert: readFileSync(new URL('./serverCert.pem', import.meta.url)),
    },
    (request, response) => handle(state, request, response),
  );

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();

  if (!address || typeof address === 'string') throw new Error('Media TLS server did not bind');

  return {
    url: `https://127.0.0.1:${address.port}`,
    requests,
    setDns(mode: TransportState['dnsMode']) {
      state.dnsMode = mode;
    },
    asset(options: AssetOptions = {}) {
      const id = String(nextId++);
      const path = `/attachments/42/${id}/payload`;
      const filePath = `files/${id}`;

      assets.set(path, options);
      assets.set(`/file/bot123:test-token/${filePath}`, options);
      return {
        id,
        path,
        fileId: id,
        url: `https://cdn.discordapp.com${path}${options.socketMismatch ? '?socket=mismatch' : ''}`,
      };
    },
    release(path: string) {
      const pending = held.get(path);

      if (!pending) throw new Error(`No held media response: ${path}`);
      held.delete(path);
      send(pending.response, pending.asset, true);
    },
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    },
  };
}

async function telegramMetadata(
  request: IncomingMessage,
  response: ServerResponse,
  assets: Map<string, AssetOptions>,
): Promise<void> {
  const chunks: Array<Buffer> = [];

  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
  const body = JSON.parse(Buffer.concat(chunks).toString()) as { file_id: string };
  const filePath = `files/${body.file_id}`;
  const asset = assets.get(`/file/bot123:test-token/${filePath}`);

  response.setHeader('content-type', 'application/json');
  response.end(
    JSON.stringify({
      ok: Boolean(asset),
      result: {
        file_id: body.file_id,
        file_path: filePath,
        file_size: asset?.data?.length ?? png.length,
      },
    }),
  );
}
