import { afterEach, expect, it, vi } from 'vitest';

import { ApiError, request } from '../src/ui/apiRequest.ts';
import { diagnosticsApi, type Diagnostics } from '../src/ui/diagnosticsApi.ts';

afterEach(() => vi.unstubAllGlobals());

it('reads diagnostics through the shared same-origin JSON transport', async () => {
  const diagnostics: Diagnostics = {
    status: 'healthy',
    uptime_seconds: 60,
    sessions: { active: 0, total: 2 },
    workers: [],
    logs: [],
  };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify(diagnostics)));

  vi.stubGlobal('fetch', fetcher);

  expect(await diagnosticsApi.diagnostics()).toEqual(diagnostics);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/ui/diagnostics', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
});

it('preserves the ApiError identity and response details for diagnostics failures', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Unavailable', errors: { status: ['Try later'] } }), {
        status: 503,
      }),
    ),
  );

  const failure = diagnosticsApi.diagnostics();

  await expect(failure).rejects.toBeInstanceOf(ApiError);
  await expect(failure).rejects.toMatchObject({
    message: 'Unavailable',
    status: 503,
    fields: { status: ['Try later'] },
  });
});

it('forwards cancellation and JSON bodies and accepts an empty mutation response', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const controller = new AbortController();

  vi.stubGlobal('fetch', fetcher);

  expect(
    await request('/api/ui/settings', 'PATCH', { timezone: 'UTC' }, { signal: controller.signal }),
  ).toBeUndefined();
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/ui/settings', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ timezone: 'UTC' }),
    signal: controller.signal,
  });
});
