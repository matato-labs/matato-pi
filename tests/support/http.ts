import type { JsonValue } from '../../src/domain/sessions/types.ts';

export type RequestOptions = RequestInit & { json?: JsonValue };

export function createHttpClient(baseUrl: () => string) {
  async function request(path: string, options: RequestOptions = {}): Promise<Response> {
    const { json, ...init } = options;
    const headers = new Headers(init.headers);
    if (json !== undefined) headers.set('content-type', 'application/json');
    return fetch(new URL(path, baseUrl()), {
      ...init,
      headers,
      body: json === undefined ? init.body : JSON.stringify(json),
      signal: init.signal ?? AbortSignal.timeout(5000),
    });
  }

  return {
    request,
    async json<T>(path: string, options?: RequestOptions): Promise<T> {
      const response = await request(path, options);
      if (!response.ok)
        throw new Error(
          `${options?.method ?? 'GET'} ${path}: ${response.status} ${await response.text()}`,
        );
      return (await response.json()) as T;
    },
  };
}
