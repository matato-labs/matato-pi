import type { RemoteSettingsModel } from './useRemoteSettings.js';

export function ConnectionList({ model }: { model: RemoteSettingsModel }) {
  const { state, bridge, disabled, action, edit } = model;

  return (
    <section aria-labelledby="connections-title">
      <h2 id="connections-title">Connections</h2>
      <ul className="remoteList">
        <li>
          <div>
            <strong>Local</strong>
            <p className="muted">This computer · managed localhost server</p>
          </div>
          <button
            className="button outline"
            disabled={!bridge || disabled}
            onClick={() => bridge && void action(() => bridge.connect('local'))}
          >
            {state?.loadedId === 'local' ? 'Reconnect Local' : 'Use Local'}
          </button>
        </li>
        {state?.remotes.map((remote) => (
          <li key={remote.id}>
            <div>
              <strong>{remote.name}</strong>
              <p className="muted mono">{remote.origin}</p>
            </div>
            <div className="remoteActions">
              <button
                className="button outline"
                disabled={disabled}
                aria-label={`Connect to ${remote.name}`}
                onClick={() => bridge && void action(() => bridge.connect(remote.id))}
              >
                {state.loadedId === remote.id ? 'Reconnect' : 'Connect'}
              </button>
              <button
                className="button outline"
                disabled={disabled}
                aria-label={`Edit ${remote.name}`}
                onClick={() => edit(remote)}
              >
                Edit
              </button>
              <button
                className="button outline"
                disabled={disabled || state.loadedId === remote.id || state.activeId === remote.id}
                aria-label={`Delete ${remote.name}`}
                onClick={() =>
                  bridge && void action(() => bridge.remove(remote.id), 'Connection deleted.')
                }
              >
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
      {state?.remotes.length === 0 && (
        <p className="muted">No remote connections. Add a named server below.</p>
      )}
      <p className="muted remoteHelp">
        Switching servers does not stop work. Local work stops when you quit Pi Bot. Deleting a
        connection does not delete server data.
      </p>
    </section>
  );
}

export function ConnectionForm({ model }: { model: RemoteSettingsModel }) {
  const { bridge, editing, name, origin, setName, setOrigin, save, clearForm, busy, disabled } =
    model;

  return (
    <section aria-labelledby="remote-form-title">
      <h2 id="remote-form-title">{editing ? 'Edit connection' : 'Add connection'}</h2>
      <form className="formStack" onSubmit={(event) => void save(event)}>
        <label className="field" htmlFor="remote-name">
          <span>Name</span>
          <input
            id="remote-name"
            required
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <div className="field">
          <label htmlFor="remote-origin">Server URL</label>
          <input
            id="remote-origin"
            aria-describedby="remote-origin-help"
            type="url"
            required
            maxLength={2048}
            placeholder="https://server.example.ts.net"
            value={origin}
            onChange={(event) => setOrigin(event.target.value)}
          />
          <small id="remote-origin-help">
            Use the private HTTPS origin from Tailscale Serve, without a path. Saving does not
            connect.
          </small>
        </div>
        <div className="formActions">
          <button className="button primary" disabled={!bridge || disabled} type="submit">
            {busy ? 'Please wait…' : 'Save connection'}
          </button>
          {editing && (
            <button
              className="button outline"
              type="button"
              disabled={disabled}
              onClick={clearForm}
            >
              Cancel edit
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
