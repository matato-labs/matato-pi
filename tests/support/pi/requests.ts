import type { JsonValue } from '../../../src/domain/sessions/types.ts';
import type { MockRequest } from './scenario.ts';

export async function performRequests(
  requests: Array<MockRequest>,
  log: (record: object) => void,
): Promise<void> {
  const baseUrl = process.env.WEB_APP_URL;
  if (!baseUrl) throw new Error('Pi bridge URL is missing');

  for (const request of requests) {
    const url = new URL(request.path, baseUrl);
    if (url.origin !== new URL(baseUrl).origin)
      throw new Error('Mock Pi requests must use the local bridge');
    const method = request.method ?? 'GET';
    const response = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${process.env.MATATO_PI_BRIDGE_TOKEN}`,
        'x-matato-pi-session': process.env.MATATO_PI_SESSION_ID!,
        'content-type': 'application/json',
        ...request.headers,
      },
      body: request.json === undefined ? undefined : JSON.stringify(request.json),
      signal: AbortSignal.timeout(5000),
    });
    const text = await response.text();
    const body = text ? (JSON.parse(text) as JsonValue) : null;
    log({
      type: 'http',
      pid: process.pid,
      path: request.path,
      method,
      status: response.status,
      body,
      cacheControl: response.headers.get('cache-control'),
    });
  }
}
