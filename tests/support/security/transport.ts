import { get, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { text } from 'node:stream/consumers';

import WebSocket from 'ws';

interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

export async function httpRequest(
  address: string,
  headers: Record<string, string> = {},
): Promise<HttpResult> {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(address, { headers, agent: false, signal: AbortSignal.timeout(5000) }, resolve).once(
      'error',
      reject,
    );
  });
  return {
    status: response.statusCode ?? 0,
    headers: response.headers,
    body: await text(response),
  };
}

export function webSocketUpgrade(address: string, headers: Record<string, string> = {}) {
  const url = new URL(address);
  url.protocol = 'ws:';

  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const socket = new WebSocket(url, { headers, handshakeTimeout: 5000 });
    socket.once('open', () => {
      socket.terminate();
      resolve({ status: 101, body: '' });
    });
    socket.once('unexpected-response', (_request, response) => {
      void text(response).then((body) => {
        resolve({ status: response.statusCode ?? 0, body });
        socket.terminate();
      }, reject);
    });
    socket.on('error', reject);
  });
}
