import { useState } from 'react';

import { PlugZap, RotateCw, ShieldOff, Unplug, X } from 'lucide-react';

import { Link, useSearchParams } from 'react-router-dom';

import { api, type Connection, type Provider } from '../api.js';

import { Feedback, Field, Loading, Page, useAction, useResource } from '../components/common.js';

/**
 * Parse unique sender IDs without changing their order.
 * @param text - IDs separated by whitespace or commas.
 * @returns Nonempty, deduplicated IDs for later allow-list validation.
 */
export function senderIds(text: string): Array<string> {
  return [...new Set(text.split(/[\s,]+/).filter(Boolean))];
}

/**
 * Show Telegram or Discord integration settings selected by the query string.
 * @returns Provider navigation, connection feedback, and the integration form.
 */
export function ChannelsScreen() {
  const [params] = useSearchParams();
  const provider: Provider = params.get('integration') === 'discord' ? 'discord' : 'telegram';
  const resource = useResource(api.connections);
  const connection = resource.value?.connections.find(
    (connection) => connection.provider === provider,
  );

  return (
    <Page id="channel-settings" title="Channels" back={{ to: '/settings', label: 'Settings' }}>
      <div className="grid min-w-0 gap-6 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-10 [&>*]:min-w-0">
        <nav
          id="channel-integrations"
          className="flex flex-wrap gap-1 sm:sticky sm:top-8 sm:flex-col sm:self-start"
          aria-label="Integrations"
        >
          {(['telegram', 'discord'] as const).map((name) => (
            <Link
              key={name}
              className="block min-h-11 rounded-md px-3 py-2.5 text-sm text-muted wrap-anywhere hover:text-base-content aria-[current=page]:bg-base-content/10 aria-[current=page]:font-semibold aria-[current=page]:text-base-content"
              id={`integration-${name}`}
              to={`/settings/channels?integration=${name}`}
              aria-current={provider === name ? 'page' : undefined}
            >
              {name === 'telegram' ? 'Telegram' : 'Discord'}
            </Link>
          ))}
        </nav>
        <div>
          <Feedback error={resource.error} />
          {resource.error && (
            <button
              className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
              title="Retry"
              aria-label="Retry"
              type="button"
              onClick={resource.reload}
            >
              <RotateCw size={12} aria-hidden="true" />
            </button>
          )}
          {resource.value ? (
            <ConnectionForm
              key={provider}
              provider={provider}
              connection={connection}
              reload={resource.reload}
            />
          ) : (
            !resource.error && <Loading label="Loading integration…" />
          )}
        </div>
      </div>
    </Page>
  );
}

function ConnectionHeading({
  provider,
  connection,
}: {
  provider: Provider;
  connection?: Connection;
}) {
  const labels: Record<string, string> = { connected: 'Connected', connecting: 'Connecting…' };

  return (
    <>
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4 pb-5">
        <h2 id="integration-heading" className="text-xl font-semibold">
          {provider === 'telegram' ? 'Telegram' : 'Discord'}
        </h2>
        <span
          id="integration-status"
          role="status"
          className={
            connection?.state === 'connected'
              ? 'flex items-center gap-2 text-xs text-success'
              : 'flex items-center gap-2 text-xs text-muted'
          }
        >
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
          {labels[connection?.state || ''] || 'Not connected'}
        </span>
      </header>
      {connection?.bot_id && (
        <p className="mb-5 text-sm text-muted wrap-anywhere">
          Verified bot:{' '}
          {connection.bot_username ? `@${connection.bot_username}` : connection.bot_id}
        </p>
      )}
    </>
  );
}

function RevokeConnection({ connection, reload }: { connection: Connection; reload: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const action = useAction();

  if (connection.credentials_configured === false)
    return (
      <p
        role="status"
        className="my-3 rounded-2xl bg-base-200 px-4 py-3 text-base-content wrap-anywhere"
      >
        Integration revoked. Enter a new bot token to reconnect.
      </p>
    );

  if (!confirm)
    return (
      <button
        id="revoke-channel"
        type="button"
        className="mt-6 inline-flex size-8 items-center justify-center rounded-md bg-error/10 text-error hover:bg-error/20 pointer-coarse:size-11"
        title="Revoke integration"
        aria-label="Revoke integration"
        onClick={() => setConfirm(true)}
      >
        <ShieldOff size={12} aria-hidden="true" />
      </button>
    );

  return (
    <div className="mt-6 rounded-2xl bg-warning/10 px-4 py-3 text-warning wrap-anywhere">
      <p>
        Revoke this integration? Its saved credential and connection authority will be removed.
        Pending work will lose permission to send.
      </p>
      <Feedback error={action.error} notice={action.notice} />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          id="confirm-revoke-channel"
          type="button"
          className="inline-flex size-8 items-center justify-center rounded-md bg-error/10 text-error hover:bg-error/20 pointer-coarse:size-11"
          title="Revoke"
          aria-label="Revoke"
          aria-busy={action.pending}
          disabled={action.pending}
          onClick={() =>
            void action.run(async () => {
              await api.revokeConnection(connection.id);
              reload();
            }, 'Integration revoked.')
          }
        >
          <ShieldOff size={12} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
          title="Cancel"
          aria-label="Cancel"
          onClick={() => setConfirm(false)}
        >
          <X size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function TokenField({
  provider,
  saved,
  token,
  setToken,
}: {
  provider: Provider;
  saved: boolean;
  token: string;
  setToken: (value: string) => void;
}) {
  const help =
    provider === 'telegram'
      ? 'Get your token from @BotFather in Telegram.'
      : 'Get your token from the Bot page in the Discord Developer Portal.';

  return (
    <Field label="Bot token" hint={`${help} Tokens are stored encrypted and are never displayed.`}>
      <input
        id="connection-bot-token"
        type="password"
        autoComplete="new-password"
        required={!saved}
        maxLength={16384}
        value={token}
        placeholder={saved ? 'Leave blank to keep the saved token' : 'Paste your bot token'}
        onChange={(event) => setToken(event.target.value)}
      />
    </Field>
  );
}

function ConnectionActions({
  connection,
  action,
  reload,
}: {
  connection?: Connection;
  action: ReturnType<typeof useAction>;
  reload: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 pt-5">
      <button
        id="save-channel-connection"
        className="inline-flex size-8 items-center justify-center rounded-md bg-primary text-primary-content hover:bg-primary/90 pointer-coarse:size-11"
        title="Save and connect"
        aria-label="Save and connect"
        aria-busy={action.pending}
        disabled={action.pending}
      >
        <PlugZap size={12} aria-hidden="true" />
      </button>
      {connection && (
        <button
          id="disconnect-channel"
          type="button"
          className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
          title="Disconnect"
          aria-label="Disconnect"
          aria-busy={action.pending}
          disabled={action.pending || connection.state === 'disconnected'}
          onClick={() =>
            void action.run(async () => {
              await api.disconnect(connection.id);
              reload();
            }, 'Integration disconnected.')
          }
        >
          <Unplug size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function ConnectionForm({
  provider,
  connection,
  reload,
}: {
  provider: Provider;
  connection?: Connection;
  reload: () => void;
}) {
  const [token, setToken] = useState('');
  const [allowList, setAllowList] = useState(connection?.allowed_sender_ids.join('\n') || '');
  const action = useAction();

  return (
    <section aria-labelledby="integration-heading">
      <ConnectionHeading provider={provider} connection={connection} />
      <Feedback error={action.error || connection?.last_error || ''} notice={action.notice} />
      <form
        id="channel-connection-form"
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();

          const ids = senderIds(allowList);

          const submittedToken = token;
          setToken('');

          if (!ids.length || ids.some((id) => id.includes('*'))) {
            action.setError('Enter at least one exact user ID. Wildcards are not allowed.');

            return;
          }

          void action.run(async () => {
            const result = await api.saveConnection(
              {
                provider,
                allowed_sender_ids: ids,
                ...(submittedToken ? { bot_token: submittedToken } : {}),
              },
              connection?.id,
            );

            try {
              if (result.connection.state !== 'connected') await api.connect(result.connection.id);

              setAllowList(ids.join('\n'));
            } finally {
              reload();
            }
          }, 'Integration connected.');
        }}
      >
        <TokenField
          provider={provider}
          saved={connection?.credentials_configured ?? !!connection}
          token={token}
          setToken={setToken}
        />
        <Field
          label="Allow list"
          hint="One exact user ID per line. Only these senders may use this bot."
        >
          <textarea
            id="connection-allow-list"
            rows={5}
            required
            placeholder="One user ID per line"
            value={allowList}
            onChange={(event) => setAllowList(event.target.value)}
          />
        </Field>
        <ConnectionActions connection={connection} action={action} reload={reload} />
      </form>
      {connection && <RevokeConnection connection={connection} reload={reload} />}
    </section>
  );
}
