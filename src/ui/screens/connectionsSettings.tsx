import { useEffect, useRef, useState } from 'react';

import { ArrowLeft, Pencil, RotateCw, Save, Trash2, X } from 'lucide-react';

import type { RemoteConnection, RemoteInput } from '../../shared/desktop.ts';

import { Feedback, Field, Loading, useAction, useResource } from '../components/common.tsx';
import { useDesktopWorkspace } from '../components/workspaceSelector.tsx';
import { Action, ActionLink } from '../components/actions.tsx';
import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../hooks/useFormDraft.ts';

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
  if (!workspace.value)
    return workspace.error ? (
      <Feedback error={workspace.error} />
    ) : (
      <Loading label="Loading workspace…" />
    );
  if (!workspace.value.local)
    return (
      <section>
        <p className="mb-3">
          Switch to Local to edit desktop connections. Other settings belong to this server. Open
          Conversations, then use Switch machine to select Local.
        </p>
        <ActionLink to="/" label="Conversations" icon={ArrowLeft} />
      </section>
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
  const restoreFocus = useRef<string | null>(null);

  useEffect(() => {
    if (!deleting && !action.pending && restoreFocus.current) {
      document.getElementById(restoreFocus.current)?.focus();
      restoreFocus.current = null;
    }
  }, [deleting, editing, action.pending]);

  return (
    <section id="settings-connections">
      <h2 id="connections-heading" tabIndex={-1} className="mb-3 text-xl font-semibold">
        Desktop connections
      </h2>
      <p className="mb-6 text-sm text-muted">
        Save server addresses here. Saving a connection does not switch machines. Open Conversations
        and use Switch machine to connect.
      </p>
      <Feedback error={resource.error || action.error} notice={action.notice} />
      {resource.error && (
        <Action label="Retry connections" icon={RotateCw} onClick={resource.reload} />
      )}
      {!resource.value && !resource.error && <Loading label="Loading connections…" />}
      <div className="my-6 space-y-3 [&>p]:py-6">
        {resource.value?.remotes.length === 0 && (
          <p className="text-muted">No remote connections saved.</p>
        )}
        {resource.value?.remotes.map((remote) => (
          <ConnectionRow key={remote.id} remote={remote}>
            <RemoteActions
              remote={remote}
              action={action}
              confirming={deleting === remote.id}
              edit={() => setEditing(remote)}
              confirm={() => setDeleting(remote.id)}
              cancel={() => {
                restoreFocus.current = `delete-remote-${remote.id}`;
                setDeleting(null);
              }}
              deleted={() => {
                if (editing?.id === remote.id) setEditing(null);
                restoreFocus.current = 'connections-heading';
                setDeleting(null);
                resource.reload();
              }}
            />
          </ConnectionRow>
        ))}
      </div>
      <ConnectionForm
        key={editing?.id ?? 'new'}
        initial={editing}
        action={action}
        saved={() => {
          restoreFocus.current = editing ? `edit-remote-${editing.id}` : 'connections-heading';
          setEditing(null);
          resource.reload();
        }}
        cancel={() => {
          restoreFocus.current = editing ? `edit-remote-${editing.id}` : 'connections-heading';
          setEditing(null);
        }}
      />
    </section>
  );
}

function RemoteActions({
  remote,
  action,
  confirming,
  edit,
  confirm,
  cancel,
  deleted,
}: {
  remote: RemoteConnection;
  action: ReturnType<typeof useAction>;
  confirming: boolean;
  edit: () => void;
  confirm: () => void;
  cancel: () => void;
  deleted: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Action
        id={`edit-remote-${remote.id}`}
        label={`Edit ${remote.name}`}
        icon={Pencil}
        disabled={action.pending}
        onClick={edit}
      />
      {confirming ? (
        <>
          <span>Delete connection?</span>
          <Action
            label={`Confirm delete ${remote.name}`}
            icon={Trash2}
            appearance="danger"
            aria-busy={action.pending}
            disabled={action.pending}
            onClick={() =>
              void action.run(async () => {
                if (!window.desktop)
                  throw new Error('Desktop connection settings are unavailable.');
                await window.desktop.connections.remove(remote.id);
                deleted();
              }, 'Connection deleted')
            }
          />
          <Action
            label="Cancel deletion"
            icon={X}
            autoFocus
            disabled={action.pending}
            onClick={cancel}
          />
        </>
      ) : (
        <Action
          id={`delete-remote-${remote.id}`}
          label={`Delete ${remote.name}`}
          icon={Trash2}
          appearance="danger"
          disabled={action.pending}
          onClick={confirm}
        />
      )}
    </div>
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
  action: ReturnType<typeof useAction>;
  saved: () => void;
  cancel: () => void;
}

function ConnectionForm({ initial, action, saved, cancel }: ConnectionFormProps) {
  const draft = useFormDraft<RemoteInput>(
    `desktop-connection:${initial?.id ?? 'new'}`,
    { name: initial?.name ?? '', origin: initial?.origin ?? '' },
    restoreConnection,
  );
  const { value, setValue } = draft;
  useUnsavedFormWarning(draft.dirty && !draft.available);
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
          autoFocus={!!initial}
          required
          maxLength={100}
          placeholder="Office server"
          disabled={action.pending}
          value={value.name}
          onChange={(event) => setValue({ ...value, name: event.target.value })}
        />
      </Field>
      <Field
        label="Server URL"
        hint="The HTTPS address of a running Matato Pi server, not this device. Saving stores the address only."
      >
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
        <Action
          type="submit"
          label="Save connection"
          icon={Save}
          appearance="primary"
          aria-busy={action.pending}
          disabled={action.pending}
        />
        {initial && (
          <Action
            label="Cancel edit"
            icon={X}
            disabled={action.pending}
            onClick={() => {
              draft.clear(value);
              cancel();
            }}
          />
        )}
      </div>
    </form>
  );
}
