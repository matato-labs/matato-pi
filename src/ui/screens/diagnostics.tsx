import { useEffect, useState } from 'react';

import { RefreshCw } from 'lucide-react';

import { diagnosticsApi as api, type Diagnostics } from '../diagnosticsApi.ts';

import { Feedback, Loading, useResource } from '../components/common.tsx';
import { Action } from '../components/actions.tsx';

import { SettingsLayout } from './settings.tsx';

function Facts({ value }: { value: Diagnostics }) {
  return (
    <dl className="my-6 max-w-2xl space-y-1 text-sm tabular-nums [&>div]:grid [&>div]:grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)] [&>div]:gap-3 [&>div]:py-3 [&_dt]:text-muted [&_dd]:m-0 [&_dd]:wrap-anywhere">
      <div>
        <dt>Status</dt>
        <dd>{value.status}</dd>
      </div>
      <div>
        <dt>Uptime</dt>
        <dd>
          {Math.floor(value.uptime_seconds / 60)}m {Math.floor(value.uptime_seconds % 60)}s
        </dd>
      </div>
      <div>
        <dt>Sessions</dt>
        <dd>
          {value.sessions.active} active / {value.sessions.total} total
        </dd>
      </div>
      {value.version && (
        <div>
          <dt>Version</dt>
          <dd>{value.version}</dd>
        </div>
      )}
      {value.memory && (
        <div>
          <dt>Memory</dt>
          <dd>
            {Math.round(value.memory.rss / 1048576)} MB RSS ·{' '}
            {Math.round(value.memory.heap_used / 1048576)} /{' '}
            {Math.round(value.memory.heap_total / 1048576)} MB heap
          </dd>
        </div>
      )}
      {value.database && (
        <div>
          <dt>Database</dt>
          <dd>
            {value.database.status}
            {value.database.size_bytes != null
              ? ` · ${(value.database.size_bytes / 1048576).toFixed(1)} MB`
              : ''}
          </dd>
        </div>
      )}
      {value.telemetry && (
        <div>
          <dt>Telemetry</dt>
          <dd>{value.telemetry.enabled ? value.telemetry.status || 'Enabled' : 'Disabled'}</dd>
        </div>
      )}
    </dl>
  );
}

function Workers({ value }: { value: Diagnostics }) {
  return (
    <>
      <h3 className="mt-7 mb-3 text-base font-semibold">Workers</h3>
      <div className="max-w-full overflow-x-auto">
        <table
          id="diagnostics-workers"
          className="w-full text-left text-xs [&_thead]:bg-base-content/5 [&_tbody_tr:nth-child(even)]:bg-base-content/5 [&_th]:p-3 [&_th]:font-semibold [&_th]:text-muted [&_td]:p-3 [&_td]:wrap-anywhere"
        >
          <thead>
            <tr>
              <th>Name</th>
              <th>State</th>
              <th>Pending</th>
              <th>Last error</th>
            </tr>
          </thead>
          <tbody>
            {value.workers.map((worker) => (
              <tr key={worker.name}>
                <td>{worker.name}</td>
                <td className="whitespace-nowrap">{worker.state}</td>
                <td>{worker.pending ?? '—'}</td>
                <td>{worker.last_error || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Metrics({ value }: { value: Diagnostics }) {
  if (!value.metrics?.length) return null;

  return (
    <>
      <h3 className="mt-7 mb-3 text-base font-semibold">Metrics</h3>
      <dl className="my-6 max-w-2xl space-y-1 text-sm tabular-nums [&>div]:grid [&>div]:grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)] [&>div]:gap-3 [&>div]:py-3 [&_dt]:text-muted [&_dd]:m-0 [&_dd]:wrap-anywhere">
        {value.metrics.map((metric) => (
          <div key={metric.name}>
            <dt>{metric.name}</dt>
            <dd>
              {new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(metric.value)}{' '}
              {metric.unit}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function Logs({ logs }: { logs: Diagnostics['logs'] }) {
  const [filter, setFilter] = useState('');
  const shown = logs.filter((log) =>
    `${log.level} ${log.message}`.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <>
      <div className="mt-7 mb-6 flex flex-wrap items-center justify-between gap-4 pb-5">
        <h3 className="text-base font-semibold">Logs</h3>
        <label className="w-full sm:w-auto">
          <span className="sr-only">Filter logs</span>
          <input
            id="diagnostics-filter"
            className="min-h-11"
            type="search"
            placeholder="Filter logs…"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>
      </div>
      <div
        className="max-h-120 space-y-3 overflow-auto font-mono text-xs"
        id="diagnostics-logs"
        aria-label="Recent logs"
      >
        {shown.map((log, index) => (
          <div key={`${log.timestamp}:${index}`} className="flex flex-wrap gap-x-3 gap-y-1 py-2">
            <time className="text-muted">{log.timestamp}</time>
            <strong className={log.level === 'error' ? 'text-error' : ''}>{log.level}</strong>
            <p className="w-full whitespace-pre-wrap wrap-anywhere">{log.message}</p>
          </div>
        ))}
        {!shown.length && (
          <p className="text-muted">
            {filter ? 'No logs match your filter.' : 'No recent log entries.'}
          </p>
        )}
      </div>
    </>
  );
}

/**
 * Show runtime health and logs with optional five-second background refreshes.
 * @returns Diagnostics settings content with manual refresh and log filtering.
 */
function DiagnosticsStatus({
  resource,
  manual,
}: {
  resource: ReturnType<typeof useResource<Diagnostics>>;
  manual: boolean;
}) {
  const message = resource.loading
    ? 'Refreshing diagnostics…'
    : resource.error
      ? 'Could not refresh. Displayed values may be out of date.'
      : manual
        ? 'Diagnostics refreshed.'
        : 'Diagnostics loaded.';
  return (
    <p role="status" className="mt-2 text-xs text-muted">
      {message}
      {resource.updatedAt !== null && (
        <>
          {' '}
          Last successful update:{' '}
          <time dateTime={new Date(resource.updatedAt).toISOString()}>
            {new Intl.DateTimeFormat(undefined, {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }).format(resource.updatedAt)}
          </time>
          .
        </>
      )}
    </p>
  );
}

export function DiagnosticsScreen() {
  const resource = useResource(api.diagnostics);
  const [live, setLive] = useState(true);
  const [manual, setManual] = useState(false);

  useEffect(() => {
    if (!live) return;

    const timer = setInterval(() => {
      if (!document.hidden) resource.reload();
    }, 5000);

    return () => clearInterval(timer);
  }, [live, resource.reload]);

  const value = resource.value;

  return (
    <SettingsLayout section="diagnostics">
      <section id="diagnostics">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4 pb-5">
          <h2 className="text-xl font-semibold">Diagnostics</h2>
          <Action
            id="refresh-diagnostics"
            label="Refresh"
            icon={RefreshCw}
            aria-busy={resource.loading}
            onClick={() => {
              setManual(true);
              resource.reload();
            }}
          />
        </div>
        <label className="flex min-h-11 items-center gap-2.5 text-sm text-muted">
          <input
            type="checkbox"
            checked={live}
            onChange={(event) => setLive(event.target.checked)}
          />{' '}
          Live updates every 5 seconds
        </label>
        <DiagnosticsStatus resource={resource} manual={manual} />
        <Feedback error={resource.error} />
        {!value && !resource.error && <Loading label="Loading diagnostics…" />}
        {value && (
          <>
            <Facts value={value} />
            <Workers value={value} />
            <Metrics value={value} />
            <Logs logs={value.logs} />
          </>
        )}
      </section>
    </SettingsLayout>
  );
}
