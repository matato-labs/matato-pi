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
  const resource = { attributes: [{ key: 'service.name', value: { stringValue: 'pi-bot' } }] };
  const resourceLogs = [{ resource, scopeLogs: [{ scope: { name: 'pi-bot' }, logRecords: logs }] }];
  const resourceSpans = [{ resource, scopeSpans: [{ scope: { name: 'pi-bot' }, spans }] }];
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

export function createOperations(
  directory: string,
  endpoint = process.env.OTEL_ENDPOINT ??
    (process.env.NODE_ENV === 'production' ? 'http://localhost:4318' : ''),
) {
  const databaseMetrics = new DatabaseMetrics();
  const logs: Array<OperationLog> = [];
  const pendingLogs: Array<TelemetryLog> = [];
  const pendingSpans: Array<TelemetrySpan> = [];
  const logDirectory = join(directory, 'logs');
  mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
  const file = join(logDirectory, 'web-app.log');
  let exporting = false;
  let exportStatus = endpoint ? 'idle' : 'disabled';
  let requests = 0;
  let failures = 0;
  let operationalFailures = 0;
  const started = Date.now();
  const redact = (message: string) =>
    redactDiagnostics(message, process.env).replace(
      /(api\.telegram\.org\/(?:file\/)?bot)[^/\s]+/g,
      '$1[redacted]',
    );
  function log(level: OperationLog['level'], message: string) {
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
  }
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
    log,
    recordQuery: databaseMetrics.record,
    reportError(error: Error) {
      operationalFailures++;
      log('error', error.message);
    },
    request(route: string, status: number, elapsedMs: number) {
      requests++;
      if (status >= 500) failures++;
      if (!endpoint) return;
      const now = Date.now();
      pendingSpans.push({
        traceId: randomBytes(16).toString('hex'),
        spanId: randomBytes(8).toString('hex'),
        name: route,
        startTimeUnixNano: `${Math.floor(now - elapsedMs)}000000`,
        endTimeUnixNano: `${now}000000`,
        kind: 2,
        status: { code: status >= 500 ? 2 : 1 },
      });
      if (pendingSpans.length > 300) pendingSpans.shift();
    },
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
        telemetry: { enabled: Boolean(endpoint), status: exportStatus },
      };
    },
    async close() {
      clearInterval(timer);
      await flush();
    },
  };
}
