import { useState } from 'react';

import type { RemoteConnection, RemoteInput } from '../../shared/desktop.js';

import { Feedback, Field, Loading, useAction, useResource } from '../components/common.js';
import { useDesktopWorkspace } from '../components/workspaceSelector.js';

const loadConnections = async () => {
  if (!window.desktop) throw new Error('Connection settings require the Local desktop workspace.');
  return window.desktop.connections.list();
};

export function ConnectionsSettings() {
  const workspace = useDesktopWorkspace();
  if (!workspace.value) return <Feedback error={workspace.error} />;
  if (!workspace.value.local)
    return (
      <p>Switch to Local to edit desktop connections. Other settings belong to this server.</p>
    );

  return (
    <>
      <Feedback error={workspace.value.error ?? ''} />
      <LocalConnections />
    </>
  );
}

function LocalConnections() {
  const resource = useResource(loadConnections);
  const action = useAction();
  const [editing, setEditing] = useState<RemoteConnection | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  return (
    <section id="settings-connections">
      <h2>Desktop connections</h2>
      <p className="muted">
        Connections stay in the Local database. Switch workspaces from the main page or the
        Workspace menu. Work continues on each server.
      </p>
      <Feedback error={resource.error || action.error} notice={action.notice} />
      {resource.error && (
        <button type="button" className="button outline" onClick={resource.reload}>
          Retry connections
        </button>
      )}
      {!resource.value && !resource.error && <Loading label="Loading connections…" />}
      <div className="recordList">
        {resource.value?.remotes.length === 0 && (
          <p className="muted">No remote connections saved.</p>
        )}
        {resource.value?.remotes.map((remote) => (
          <div key={remote.id} className="secretRow">
            <div>
              <p>{remote.name}</p>
              <small className="breakWords">{remote.origin}</small>
            </div>
            <div className="actions">
              <button
                type="button"
                className="button ghost small"
                disabled={action.pending}
                onClick={() => setEditing(remote)}
                aria-label={`Edit ${remote.name}`}
              >
                Edit
              </button>
              {deleting === remote.id ? (
                <>
                  <span>Delete connection?</span>
                  <button
                    type="button"
                    className="button outline small danger"
                    disabled={action.pending}
                    onClick={() =>
                      void action.run(async () => {
                        await window.desktop?.connections.remove(remote.id);
                        if (editing?.id === remote.id) setEditing(null);
                        setDeleting(null);
                        resource.reload();
                      }, 'Connection deleted')
                    }
                  >
                    Confirm delete {remote.name}
                  </button>
                  <button
                    type="button"
                    className="button ghost small"
                    onClick={() => setDeleting(null)}
                  >
                    Cancel deletion
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="button ghost small danger"
                  disabled={action.pending}
                  onClick={() => setDeleting(remote.id)}
                  aria-label={`Delete ${remote.name}`}
                >
                  Delete
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      <ConnectionForm
        key={editing?.id ?? 'new'}
        initial={editing}
        saved={() => {
          setEditing(null);
          resource.reload();
        }}
        cancel={() => setEditing(null)}
      />
    </section>
  );
}

function ConnectionForm({
  initial,
  saved,
  cancel,
}: {
  initial: RemoteConnection | null;
  saved: () => void;
  cancel: () => void;
}) {
  const [value, setValue] = useState<RemoteInput>(initial ?? { name: '', origin: '' });
  const action = useAction();

  return (
    <form
      className="formStack"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => {
          await window.desktop?.connections.save(value);
          setValue({ name: '', origin: '' });
          saved();
        }, 'Connection saved');
      }}
    >
      <h3>{initial ? `Edit ${initial.name}` : 'Add connection'}</h3>
      <Feedback error={action.error} notice={action.notice} />
      <Field label="Name">
        <input
          required
          maxLength={100}
          value={value.name}
          onChange={(event) => setValue({ ...value, name: event.target.value })}
        />
      </Field>
      <Field
        label="Server URL"
        hint="HTTPS origin only, for example https://office.example.ts.net. No paths or credentials."
      >
        <input
          required
          type="url"
          maxLength={2048}
          value={value.origin}
          onChange={(event) => setValue({ ...value, origin: event.target.value })}
        />
      </Field>
      <div className="formActions">
        <button className="button primary" disabled={action.pending}>
          {action.pending ? 'Saving…' : 'Save connection'}
        </button>
        {initial && (
          <button
            type="button"
            className="button outline"
            disabled={action.pending}
            onClick={cancel}
          >
            Cancel edit
          </button>
        )}
      </div>
    </form>
  );
}
