import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

import { redactDiagnostics } from '../pi/environment.js';
import { DatabaseMetrics } from './databaseMetrics.js';

export interface OperationLog {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

interface TelemetrySpan {
  traceId: string;
  spanId: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  kind: number;
  status: { code: number };
}

interface TelemetryLog {
  timeUnixNano: string;
  severityText: string;
  body: { stringValue: string };
}

function rotateFile(file: string) {
  if (!existsSync(file) || statSync(file).size <= 10_485_760) return;
  if (existsSync(`${file}.5`)) unlinkSync(`${file}.5`);
  for (let index = 4; index >= 1; index--) {
    if (existsSync(`${file}.${index}`)) renameSync(`${file}.${index}`, `${file}.${index + 1}`);
  }
  renameSync(file, `${file}.1`);
}

async function exportTelemetry(
  endpoint: string,
  logs: Array<TelemetryLog>,
  spans: Array<TelemetrySpan>,
) {
  const resource = { attributes: [{ key: 'service.name', value: { stringValue: 'matato-pi' } }] };
  const resourceLogs = [
    { resource, scopeLogs: [{ scope: { name: 'matato-pi' }, logRecords: logs }] },
  ];
  const resourceSpans = [{ resource, scopeSpans: [{ scope: { name: 'matato-pi' }, spans }] }];
  const base = endpoint.replace(/\/$/, '');
  return Promise.all([
    fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resourceLogs }),
      signal: AbortSignal.timeout(3000),
    }),
    fetch(`${base}/v1/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resourceSpans }),
      signal: AbortSignal.timeout(3000),
    }),
  ]);
}

function createLog(
  directory: string,
  endpoint: string,
  logs: Array<OperationLog>,
  pendingLogs: Array<TelemetryLog>,
) {
  const logDirectory = join(directory, 'logs');
  mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
  const file = join(logDirectory, 'web-app.log');
  const redact = (message: string) =>
    redactDiagnostics(message, process.env).replace(
      /(api\.telegram\.org\/(?:file\/)?bot)[^/\s]+/g,
      '$1[redacted]',
    );

  /**
   * Retain a redacted log record and append it to the rotating private log file.
   * @param level - Record severity.
   * @param message - Text to redact before retention and optional export.
   * @returns Nothing.
   * @throws If log rotation or file writing fails.
   */
  return function log(level: OperationLog['level'], message: string) {
    const record = { timestamp: new Date().toISOString(), level, message: redact(message) };
    logs.push(record);
    if (logs.length > 300) logs.shift();

    rotateFile(file);
    appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });

    if (endpoint) {
      pendingLogs.push({
        timeUnixNano: `${Date.now()}000000`,
        severityText: level.toUpperCase(),
        body: { stringValue: record.message },
      });
      if (pendingLogs.length > 300) pendingLogs.shift();
    }
  };
}

function requestSpan(route: string, status: number, elapsedMs: number): TelemetrySpan {
  const now = Date.now();

  return {
    traceId: randomBytes(16).toString('hex'),
    spanId: randomBytes(8).toString('hex'),
    name: route,
    startTimeUnixNano: `${Math.floor(now - elapsedMs)}000000`,
    endTimeUnixNano: `${now}000000`,
    kind: 2,
    status: { code: status >= 500 ? 2 : 1 },
  };
}

function telemetryExporter(
  endpoint: string,
  pendingLogs: Array<TelemetryLog>,
  pendingSpans: Array<TelemetrySpan>,
) {
  let exporting = false;
  let exportStatus = endpoint ? 'idle' : 'disabled';

  async function flush() {
    if (!endpoint || exporting || (!pendingLogs.length && !pendingSpans.length)) return;
    exporting = true;

    try {
      const results = await exportTelemetry(
        endpoint,
        pendingLogs.splice(0),
        pendingSpans.splice(0),
      );
      exportStatus = results.every((response) => response.ok) ? 'connected' : 'export failed';
      await Promise.all(results.map((response) => response.body?.cancel()));
    } catch {
      exportStatus = 'unavailable';
    } finally {
      exporting = false;
    }
  }

  const timer = setInterval(() => {
    void flush();
  }, 5000);
  timer.unref();

  return {
    /**
     * Read exporter health.
     * @returns The latest status, including disabled or unavailable.
     */
    status: () => exportStatus,

    /**
     * Stop periodic export and attempt to flush queued telemetry.
     * @returns Completion of this attempt; export failures update status instead of rejecting.
     */
    async close() {
      clearInterval(timer);
      await flush();
    },
  };
}

/**
 * Create bounded redacted logs, aggregate metrics, and optional OTLP export.
 * @param directory - Application data directory containing the private log directory.
 * @param endpoint - OTLP HTTP base URL; an empty string disables export.
 * @returns Logging, request/query metrics, diagnostics, and shutdown operations.
 * @throws If the private log directory cannot be created.
 */
export function createOperations(
  directory: string,
  endpoint = process.env.OTEL_ENDPOINT ??
    (process.env.NODE_ENV === 'production' ? 'http://localhost:4318' : ''),
) {
  const databaseMetrics = new DatabaseMetrics();
  const logs: Array<OperationLog> = [];
  const pendingLogs: Array<TelemetryLog> = [];
  const pendingSpans: Array<TelemetrySpan> = [];
  const log = createLog(directory, endpoint, logs, pendingLogs);
  let requests = 0;
  let failures = 0;
  let operationalFailures = 0;
  const started = Date.now();

  const telemetry = telemetryExporter(endpoint, pendingLogs, pendingSpans);

  return {
    log,
    /**
     * Accumulate a database timing measurement without retaining query text.
     * @param measurement - Preparation or execution timing and failure status.
     * @returns Nothing.
     */
    recordQuery: databaseMetrics.record,

    /**
     * Count and log an operational failure.
     * @param error - Error whose message is redacted before logging.
     * @returns Nothing.
     * @throws If log rotation or file writing fails.
     */
    reportError(error: Error) {
      operationalFailures++;
      log('error', error.message);
    },

    /**
     * Count an HTTP response and queue a bounded telemetry span when enabled.
     * @param route - Method and route template, without sensitive request values.
     * @param status - HTTP response status.
     * @param elapsedMs - Request duration in milliseconds.
     * @returns Nothing.
     */
    request(route: string, status: number, elapsedMs: number) {
      requests++;
      if (status >= 500) failures++;
      if (!endpoint) return;
      pendingSpans.push(requestSpan(route, status, elapsedMs));
      if (pendingSpans.length > 300) pendingSpans.shift();
    },

    /**
     * Read process health, retained logs, aggregate metrics, and export status.
     * @returns A dashboard snapshot with a copy of the log array.
     */
    snapshot() {
      const memory = process.memoryUsage();
      return {
        uptime_seconds: Math.floor((Date.now() - started) / 1000),
        memory: { rss: memory.rss, heap_used: memory.heapUsed, heap_total: memory.heapTotal },
        logs: [...logs],
        metrics: [
          { name: 'HTTP requests', value: requests },
          { name: 'HTTP failures', value: failures },
          { name: 'Operational failures', value: operationalFailures },
          ...databaseMetrics.values(),
        ],
        telemetry: { enabled: Boolean(endpoint), status: telemetry.status() },
      };
    },

    /**
     * Stop periodic telemetry export and attempt to flush pending records.
     * @returns Completion of this flush attempt; export failures update status instead of rejecting.
     */
    close: telemetry.close,
  };
}
