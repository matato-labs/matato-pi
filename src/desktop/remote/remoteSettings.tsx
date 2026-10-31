import type { RemoteState } from '../remoteContract.js';

import { ConnectionForm, ConnectionList } from './remoteControls.js';
import { useRemoteSettings } from './useRemoteSettings.js';

function executionStatus(state: RemoteState) {
  const label = (id: string) =>
    id === 'local' ? 'Local' : (state.remotes.find((entry) => entry.id === id)?.name ?? 'Unknown');
  if (state.pendingId) return `Connecting to ${label(state.pendingId)}…`;
  if (state.loadedId) return `Execution: ${label(state.loadedId)}`;

  return 'No workspace connected';
}

export function RemoteSettings() {
  const model = useRemoteSettings();
  const { state, bridge, failure, notice } = model;

  return (
    <main className="remoteManager page">
      <div className="pageInner">
        <p className="muted">Desktop settings</p>
        <h1>Remote</h1>
        <p>
          Choose where Pi Bot runs. Each server has its own agents, conversations, files, and
          settings.
        </p>
        {!bridge && <p role="alert">Open Remote settings from the Pi Bot desktop application.</p>}
        {state && (
          <p className="remoteStatus" role="status">
            {executionStatus(state)}
            {state.localRunning && '. Local is running on this computer.'}
          </p>
        )}
        {(failure || state?.error) && (
          <p className="remoteError" role="alert">
            {failure || state?.error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        <ConnectionList model={model} />
        <ConnectionForm model={model} />
      </div>
    </main>
  );
}
