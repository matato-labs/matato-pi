import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, onTestFinished, vi } from 'vitest';

import { createOperations } from '../src/server/operations.ts';

function telemetryFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'piTelemetry'));
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => new Response(null, { status: 200 }));

  vi.stubGlobal('fetch', fetch);

  const operations = createOperations(directory, 'http://collector.local/');

  onTestFinished(async () => {
    await operations.close();
    vi.unstubAllGlobals();
    rmSync(directory, { recursive: true, force: true });
  });

  return { operations, fetch };
}

it('flushes redacted logs and request spans with unchanged OTLP resource and scope payloads', async () => {
  const { operations, fetch } = telemetryFixture();

  operations.log('warn', 'Bearer privateToken');
  operations.request('POST /api/ui/sessions', 503, 12);
  await operations.close();

  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'http://collector.local/v1/logs',
    'http://collector.local/v1/traces',
  ]);

  const resource = { attributes: [{ key: 'service.name', value: { stringValue: 'matato-pi' } }] };

  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
    resourceLogs: [
      {
        resource,
        scopeLogs: [
          {
            scope: { name: 'matato-pi' },
            logRecords: [
              {
                timeUnixNano: expect.stringMatching(/^\d+000000$/),
                severityText: 'WARN',
                body: { stringValue: 'Bearer [redacted]' },
              },
            ],
          },
        ],
      },
    ],
  });
  expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
    resourceSpans: [
      {
        resource,
        scopeSpans: [
          {
            scope: { name: 'matato-pi' },
            spans: [
              {
                traceId: expect.stringMatching(/^[a-f0-9]{32}$/),
                spanId: expect.stringMatching(/^[a-f0-9]{16}$/),
                name: 'POST /api/ui/sessions',
                startTimeUnixNano: expect.stringMatching(/^\d+000000$/),
                endTimeUnixNano: expect.stringMatching(/^\d+000000$/),
                kind: 2,
                status: { code: 2 },
              },
            ],
          },
        ],
      },
    ],
  });
  expect(fetch.mock.calls.every(([, options]) => options?.method === 'POST')).toBe(true);
  expect(operations.snapshot().telemetry).toEqual({ enabled: true, status: 'connected' });

  await operations.close();

  expect(fetch).toHaveBeenCalledTimes(2);
});

it('reports rejected telemetry exports without rejecting application shutdown', async () => {
  const { operations, fetch } = telemetryFixture();

  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  operations.log('info', 'event');
  await operations.close();

  expect(operations.snapshot().telemetry.status).toBe('export failed');
});

it('reports unavailable telemetry without leaking transport errors into application shutdown', async () => {
  const { operations, fetch } = telemetryFixture();

  fetch.mockRejectedValueOnce(new Error('offline'));
  operations.request('GET /api/ui/diagnostics', 200, 1);
  await operations.close();

  expect(operations.snapshot().telemetry.status).toBe('unavailable');
});
