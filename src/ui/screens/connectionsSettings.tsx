import { useState } from 'react';

import { Pencil, RotateCw, Save, Trash2, X } from 'lucide-react';

import type { RemoteConnection, RemoteInput } from '../../shared/desktop.js';

import { Feedback, Field, Loading, useAction, useResource } from '../components/common.js';
import { useDesktopWorkspace } from '../components/workspaceSelector.js';
import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../hooks/useFormDraft.js';

function restoreConnection(value: DraftValue): RemoteInput | null {
  if (
    !draftFields(value) ||
    typeof value.name !== 'string' ||
    value.name.length > 100 ||
    typeof value.origin !== 'string' ||
    value.origin.length > 2048
  )
    return null;
  return { name: value.name, origin: value.origin };
}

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
          className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
          title="Retry connections"
          aria-label="Retry connections"
          onClick={resource.reload}
        >
          <RotateCw size={12} aria-hidden="true" />
        </button>
      )}
      {!resource.value && !resource.error && <Loading label="Loading connections…" />}
      <div className="my-6 space-y-3 [&>p]:py-6">
        {resource.value?.remotes.length === 0 && (
          <p className="text-muted">No remote connections saved.</p>
        )}
        {resource.value?.remotes.map((remote) => (
          <ConnectionRow key={remote.id} remote={remote}>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
                title={`Edit ${remote.name}`}
                disabled={action.pending}
                onClick={() => setEditing(remote)}
                aria-label={`Edit ${remote.name}`}
              >
                <Pencil size={12} aria-hidden="true" />
              </button>
              {deleting === remote.id ? (
                <>
                  <span>Delete connection?</span>
                  <button
                    type="button"
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-error/10 px-4 py-2 text-sm font-semibold text-error hover:bg-error/20"
                    title={`Confirm delete ${remote.name}`}
                    aria-label={`Confirm delete ${remote.name}`}
                    aria-busy={action.pending}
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
                    <Trash2 size={16} aria-hidden="true" /> Delete connection
                  </button>
                  <button
                    type="button"
                    className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
                    title="Cancel deletion"
                    aria-label="Cancel deletion"
                    onClick={() => setDeleting(null)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="inline-flex size-8 items-center justify-center rounded-md bg-error/10 text-error hover:bg-error/20 pointer-coarse:size-11"
                  title={`Delete ${remote.name}`}
                  disabled={action.pending}
                  onClick={() => setDeleting(remote.id)}
                  aria-label={`Delete ${remote.name}`}
                >
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          </ConnectionRow>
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

function ConnectionRow({
  remote,
  children,
}: {
  remote: RemoteConnection;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 py-4 [&>div]:min-w-0">
      <div>
        <p>{remote.name}</p>
        <small className="text-xs text-muted wrap-anywhere">{remote.origin}</small>
      </div>
      {children}
    </div>
  );
}

interface ConnectionFormProps {
  initial: RemoteConnection | null;
  saved: () => void;
  cancel: () => void;
}

function ConnectionForm({ initial, saved, cancel }: ConnectionFormProps) {
  const draft = useFormDraft<RemoteInput>(
    `desktop-connection:${initial?.id ?? 'new'}`,
    { name: initial?.name ?? '', origin: initial?.origin ?? '' },
    restoreConnection,
  );
  const { value, setValue } = draft;
  useUnsavedFormWarning(draft.dirty && !draft.available);
  const action = useAction();
  if (!draft.ready) return <Loading label="Loading connection draft…" />;

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => {
          if (!window.desktop) throw new Error('Desktop connection settings are unavailable.');
          await window.desktop.connections.save({
            ...value,
            ...(initial ? { id: initial.id } : {}),
          });
          setValue({ name: '', origin: '' });
          draft.clear({ name: '', origin: '' });
          saved();
        }, 'Connection saved');
      }}
    >
      <h3 className="text-base font-semibold">
        {initial ? `Edit ${initial.name}` : 'Add connection'}
      </h3>
      <Feedback error={action.error} notice={action.notice} />
      {draft.recovered && (
        <p role="status" className="text-sm text-muted">
          Recovered your unsaved connection draft.
        </p>
      )}
      {draft.dirty && !draft.available && (
        <p role="status" className="text-sm text-warning">
          Draft storage is unavailable. Keep this form open until you save.
        </p>
      )}
      <Field label="Name">
        <input
          required
          maxLength={100}
          placeholder="Office server"
          disabled={action.pending}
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
          disabled={action.pending}
          value={value.origin}
          onChange={(event) => setValue({ ...value, origin: event.target.value })}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3 pt-5">
        <button
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-content hover:bg-primary/90"
          title="Save connection"
          aria-label="Save connection"
          aria-busy={action.pending}
          disabled={action.pending}
        >
          <Save size={16} aria-hidden="true" /> Save connection
        </button>
        {initial && (
          <button
            type="button"
            className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
            title="Cancel edit"
            aria-label="Cancel edit"
            disabled={action.pending}
            onClick={() => {
              draft.clear(value);
              cancel();
            }}
          >
            <X size={12} aria-hidden="true" />
          </button>
        )}
      </div>
    </form>
  );
}
