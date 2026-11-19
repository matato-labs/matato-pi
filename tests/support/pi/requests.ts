import type { JsonValue } from '../../../src/domain/sessions/types.ts';
import type { MockRequest, MockTurn } from './scenario.ts';

export async function performTools(
  calls: MockTurn['tools'],
  log: (record: object) => void,
): Promise<void> {
  if (!calls?.length) return;

  const { loadTools, callTool, resultText } =
    await import('../../../pi-package/tests/toolFixture.ts');
  const tools = await loadTools(process.cwd(), ['bot-messages']);

  for (const { name, args } of calls) {
    const text = resultText(await callTool(tools, name, args));

    log({ type: 'tool', pid: process.pid, name, text });
  }
}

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
