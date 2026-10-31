import { useEffect, useState } from 'react';

import { RefreshCw } from 'lucide-react';

import { api, type Diagnostics } from '../api.js';

import { Feedback, Loading, useResource } from '../components/common.js';

import { SettingsLayout } from './settings.js';

function Facts({ value }: { value: Diagnostics }) {
  return (
    <dl className="diagnosticFacts">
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
      <h3>Workers</h3>
      <div className="tableScroll">
        <table id="diagnostics-workers">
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
                <td>{worker.state}</td>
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
      <h3>Metrics</h3>
      <dl className="diagnosticFacts">
        {value.metrics.map((metric) => (
          <div key={metric.name}>
            <dt>{metric.name}</dt>
            <dd>
              {metric.value} {metric.unit}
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
      <div className="integrationHeader">
        <h3>Logs</h3>
        <label>
          <span className="srOnly">Filter logs</span>
          <input
            id="diagnostics-filter"
            type="search"
            placeholder="Filter logs…"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>
      </div>
      <div className="logList" id="diagnostics-logs" aria-label="Recent logs">
        {shown.map((log, index) => (
          <div key={`${log.timestamp}:${index}`} className="logRow">
            <time>{log.timestamp}</time>
            <strong className={log.level === 'error' ? 'errorText' : ''}>{log.level}</strong>
            <p>{log.message}</p>
          </div>
        ))}
        {!shown.length && (
          <p className="muted">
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
export function DiagnosticsScreen() {
  const resource = useResource(api.diagnostics);
  const [live, setLive] = useState(true);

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
        <div className="integrationHeader">
          <h2>Diagnostics</h2>
          <button
            id="refresh-diagnostics"
            className="button outline small"
            type="button"
            onClick={resource.reload}
          >
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
        <label className="checkboxLabel">
          <input
            type="checkbox"
            checked={live}
            onChange={(event) => setLive(event.target.checked)}
          />{' '}
          Live updates every 5 seconds
        </label>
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
