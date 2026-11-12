import { useRef, useState } from 'react';
import { Check, KeyRound, Pencil, Plus, RotateCw, Trash2, X } from 'lucide-react';

import { api } from '../api.ts';
import type { Webhook, WebhookSecret } from '../../shared/apiTypes.ts';

import { Action } from './actions.tsx';
import { CopyButton, Feedback, Loading, useAction, useResource } from './common.tsx';
import { WebhookEditor } from './webhookEditor.tsx';

const endpoint = (id: string) =>
  new URL(`/api/webhooks/${encodeURIComponent(id)}/events`, window.location.href).href;

function OneTimeSecret({ value, onDismiss }: { value: WebhookSecret; onDismiss: () => void }) {
  return (
    <section
      aria-label="New webhook secret"
      className="my-3 space-y-3 rounded-md bg-base-200 p-3 text-sm"
    >
      <h4 className="font-semibold">Copy the secret now</h4>
      <p>
        This secret is shown once. Store it securely. Send it in the Authorization header, never in
        the URL. Copy and dismiss this secret before creating a webhook or rotating another secret.
      </p>
      <code className="block whitespace-pre-wrap wrap-anywhere">Bearer {value.token}</code>
      <CopyButton text={value.token} label="Copy webhook secret" />
      <p>POST JSON to:</p>
      <code className="block wrap-anywhere">{endpoint(value.webhook.id)}</code>
      <CopyButton text={endpoint(value.webhook.id)} label="Copy webhook endpoint" />
      <pre className="whitespace-pre-wrap wrap-anywhere">
        {'{"event_id":"unique-event-id","payload":{"message":"Example event"}}'}
      </pre>
      <p className="text-xs text-muted">
        Use the same event_id when retrying the same payload. Changed payloads return 409. Omit
        event_id only when each request is a new event. The response is a 202 turn receipt, not the
        bot’s answer. Maximum request size: 32 KB.
      </p>
      <Action label="Dismiss secret" icon={X} onClick={onDismiss} />
    </section>
  );
}

function WebhookEndpoint({ webhook }: { webhook: Webhook }) {
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-3 text-xs">
        Endpoint and request format
      </summary>
      <code className="block text-xs wrap-anywhere">{endpoint(webhook.id)}</code>
      <CopyButton text={endpoint(webhook.id)} label={`Copy endpoint for ${webhook.name}`} />
      <p className="my-2 text-xs text-muted">
        POST JSON with an Authorization: Bearer header. Use{' '}
        {'{ "event_id": "unique-id", "payload": { "message": "Example" } }'}. Retry the same payload
        with the same event_id to avoid a duplicate turn. Maximum request size: 32 KB.
      </p>
    </details>
  );
}

type WebhookRowProps = {
  webhook: Webhook;
  archived: boolean;
  reload: () => void;
  secretBlocked: boolean;
  onRotate: (id: string) => Promise<void>;
};

function WebhookRow({ webhook, archived, reload, secretBlocked, onRotate }: WebhookRowProps) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'delete' | 'rotate' | null>(null);
  const action = useAction();
  const editButton = useRef<HTMLButtonElement>(null);
  const finish = () => {
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus());
  };

  if (editing)
    return (
      <WebhookEditor
        agentId={webhook.agent_id}
        webhook={webhook}
        onSaved={() => {
          reload();
          finish();
        }}
        onCancel={finish}
      />
    );

  return (
    <article className="min-w-0 px-2 py-4" aria-label={webhook.name}>
      <h4 className="text-sm font-medium wrap-anywhere">{webhook.name}</h4>
      <p className="my-2 text-xs text-muted">
        {webhook.enabled ? 'Enabled' : 'Disabled'}
        {archived ? ' · Bot archived; events rejected' : ''}
      </p>
      <WebhookEndpoint webhook={webhook} />
      <Feedback error={action.error} />
      <div className="flex flex-wrap items-center gap-1">
        <label className="flex min-h-11 items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={webhook.enabled}
            disabled={action.pending || archived}
            onChange={(event) => {
              const enabled = event.target.checked;
              void action.run(async () => {
                await api.updateWebhook(webhook.id, { enabled });
                reload();
              });
            }}
          />{' '}
          Enabled
        </label>
        <Action
          ref={editButton}
          label={`Edit ${webhook.name}`}
          icon={Pencil}
          disabled={action.pending}
          onClick={() => setEditing(true)}
        />
        <Action
          label={`Rotate secret for ${webhook.name}`}
          icon={KeyRound}
          disabled={action.pending || secretBlocked}
          onClick={() => setConfirm('rotate')}
        />
        <Action
          label={`Delete ${webhook.name}`}
          icon={Trash2}
          appearance="danger"
          disabled={action.pending}
          onClick={() => setConfirm('delete')}
        />
      </div>
      {confirm && (
        <WebhookConfirmation
          kind={confirm}
          action={action}
          secretBlocked={secretBlocked}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            if (confirm === 'delete') await api.deleteWebhook(webhook.id);
            else await onRotate(webhook.id);
            setConfirm(null);
            reload();
          }}
        />
      )}
    </article>
  );
}

function WebhookConfirmation({
  kind,
  action,
  secretBlocked,
  onCancel,
  onConfirm,
}: {
  kind: 'delete' | 'rotate';
  action: ReturnType<typeof useAction>;
  secretBlocked: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  return (
    <div className="space-y-2 py-3 text-sm">
      <p>
        {kind === 'delete'
          ? 'Delete this webhook? New events will be rejected. Queued turns remain in the conversation.'
          : 'Rotate this secret? The old secret will stop working immediately.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <Action
          label={kind === 'delete' ? 'Confirm delete webhook' : 'Confirm rotate secret'}
          icon={Check}
          disabled={action.pending || (kind === 'rotate' && secretBlocked)}
          aria-busy={action.pending}
          onClick={() => void action.run(onConfirm)}
        />
        <Action
          label="Cancel confirmation"
          icon={X}
          autoFocus
          disabled={action.pending}
          onClick={onCancel}
        />
      </div>
    </div>
  );
}

function WebhookStatus({
  resource,
  empty,
}: {
  resource: ReturnType<typeof useResource<Awaited<ReturnType<typeof api.webhooks>>>>;
  empty: boolean;
}) {
  if (resource.error)
    return (
      <>
        <Feedback error={resource.error} />
        <Action label="Retry webhooks" icon={RotateCw} onClick={resource.reload} />
      </>
    );
  if (resource.loading) return <Loading label="Loading webhooks…" />;
  if (empty)
    return (
      <p className="px-2 py-3 text-xs text-muted">
        No webhooks yet. Receive an event to start work in this conversation.
      </p>
    );

  return null;
}

function WebhookManager({ agentId, archived }: { agentId: number; archived: boolean }) {
  const resource = useResource(api.webhooks);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<WebhookSecret | null>(null);
  const [rotating, setRotating] = useState(false);
  const rotate = async (id: string) => {
    setRotating(true);
    try {
      setSecret(await api.rotateWebhook(id));
    } finally {
      setRotating(false);
    }
  };
  const createButton = useRef<HTMLButtonElement>(null);
  const finish = () => {
    setCreating(false);
    requestAnimationFrame(() => createButton.current?.focus());
  };
  const owned = resource.value?.webhooks.filter((webhook) => webhook.agent_id === agentId) ?? [];

  return (
    <>
      <p className="px-2 py-2 text-xs leading-relaxed text-muted">
        Events queue work in this bot’s standing conversation. This application has no management
        login. Keep the whole application private. Exposing the entire backend publicly also exposes
        management. The sender must reach this server through your existing private network or a
        proxy. A public proxy must expose only the exact POST /api/webhooks/&lt;id&gt;/events path
        for this webhook and keep every other route private. A bearer secret does not make this
        server publicly reachable. No tunnel is created.
      </p>
      <WebhookStatus resource={resource} empty={!owned.length && !creating} />
      {secret && <OneTimeSecret value={secret} onDismiss={() => setSecret(null)} />}
      {!creating && !archived && (
        <Action
          ref={createButton}
          label="New webhook"
          icon={Plus}
          disabled={rotating || !!secret}
          onClick={() => setCreating(true)}
        />
      )}
      {creating && (
        <WebhookEditor
          agentId={agentId}
          onSaved={(value) => {
            setSecret(value ?? null);
            resource.reload();
            finish();
          }}
          onCancel={finish}
        />
      )}
      {owned.map((webhook) => (
        <WebhookRow
          key={webhook.id}
          webhook={webhook}
          archived={archived}
          reload={resource.reload}
          secretBlocked={creating || rotating || !!secret}
          onRotate={rotate}
        />
      ))}
    </>
  );
}

/** Load on first expansion; preserve pending requests and secrets across collapse. */
export function Webhooks({ agentId, archived }: { agentId: number; archived: boolean }) {
  const [loaded, setLoaded] = useState(false);

  return (
    <details className="mt-6" onToggle={(event) => event.currentTarget.open && setLoaded(true)}>
      <summary className="min-h-11 cursor-pointer rounded px-2 py-3 text-sm font-semibold">
        Webhooks
      </summary>
      {loaded && <WebhookManager key={agentId} agentId={agentId} archived={archived} />}
    </details>
  );
}
