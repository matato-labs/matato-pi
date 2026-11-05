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
      <h2 className="mb-6 text-xl font-semibold">Desktop connections</h2>
      <Feedback error={resource.error || action.error} notice={action.notice} />
      {resource.error && (
        <button
          type="button"
          className="inline-flex min-h-11 items-center justify-center rounded-full bg-base-200 px-4 py-2 text-sm font-semibold text-base-content hover:bg-base-content/10"
          onClick={resource.reload}
        >
          Retry connections
        </button>
      )}
      {!resource.value && !resource.error && <Loading label="Loading connections…" />}
      <div className="my-6 space-y-3 [&>p]:py-6">
        {resource.value?.remotes.length === 0 && (
          <p className="text-muted">No remote connections saved.</p>
        )}
        {resource.value?.remotes.map((remote) => (
          <div
            key={remote.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-base-200 p-4 [&>div]:min-w-0"
          >
            <div>
              <p>{remote.name}</p>
              <small className="text-xs text-muted wrap-anywhere">{remote.origin}</small>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="inline-flex min-h-11 items-center justify-center rounded-full bg-base-100 px-3 py-2 text-sm font-semibold text-base-content hover:bg-base-content/10"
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
                    className="inline-flex min-h-11 items-center justify-center rounded-full bg-error/10 px-3 py-2 text-sm font-semibold text-error hover:bg-error/20"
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
                    className="inline-flex min-h-11 items-center justify-center rounded-full bg-base-100 px-3 py-2 text-sm font-semibold text-base-content hover:bg-base-content/10"
                    onClick={() => setDeleting(null)}
                  >
                    Cancel deletion
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center justify-center rounded-full bg-error/10 px-3 py-2 text-sm font-semibold text-error hover:bg-error/20"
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
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => {
          await window.desktop?.connections.save(value);
          setValue({ name: '', origin: '' });
          saved();
        }, 'Connection saved');
      }}
    >
      <h3 className="text-base font-semibold">
        {initial ? `Edit ${initial.name}` : 'Add connection'}
      </h3>
      <Feedback error={action.error} notice={action.notice} />
      <Field label="Name">
        <input
          required
          maxLength={100}
          placeholder="Office server"
          value={value.name}
          onChange={(event) => setValue({ ...value, name: event.target.value })}
        />
      </Field>
      <Field label="Server URL">
        <input
          required
          type="url"
          maxLength={2048}
          placeholder="https://office.example.ts.net"
          value={value.origin}
          onChange={(event) => setValue({ ...value, origin: event.target.value })}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3 pt-5">
        <button
          className="inline-flex min-h-11 items-center justify-center rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-content hover:bg-primary/90"
          disabled={action.pending}
        >
          {action.pending ? 'Saving…' : 'Save connection'}
        </button>
        {initial && (
          <button
            type="button"
            className="inline-flex min-h-11 items-center justify-center rounded-full bg-base-200 px-4 py-2 text-sm font-semibold text-base-content hover:bg-base-content/10"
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
