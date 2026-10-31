import { useState } from 'react';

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
    <Page id="channel-settings" title="Channels">
      <Link id="channels-settings-back" to="/settings" className="backLink">
        Settings
      </Link>
      <div className="settingsGrid">
        <nav id="channel-integrations" className="settingsNav" aria-label="Integrations">
          {(['telegram', 'discord'] as const).map((name) => (
            <Link
              key={name}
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
            <button className="button outline" type="button" onClick={resource.reload}>
              Retry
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
      <header className="integrationHeader">
        <h2 id="integration-heading">{provider === 'telegram' ? 'Telegram' : 'Discord'}</h2>
        <span
          id="integration-status"
          role="status"
          className={connection?.state === 'connected' ? 'successText' : 'muted'}
        >
          <span aria-hidden="true" className="statusDot" />
          {labels[connection?.state || ''] || 'Not connected'}
        </span>
      </header>
      {connection?.bot_id && (
        <p className="muted">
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
      <p role="status" className="feedback">
        Integration revoked. Enter a new bot token to reconnect.
      </p>
    );

  if (!confirm)
    return (
      <button
        id="revoke-channel"
        type="button"
        className="button ghost danger"
        onClick={() => setConfirm(true)}
      >
        Revoke integration
      </button>
    );

  return (
    <div className="revokeConnection feedback warning">
      <p>
        Revoke this integration? Its saved credential and connection authority will be removed.
        Pending work will lose permission to send.
      </p>
      <Feedback error={action.error} notice={action.notice} />
      <div className="actions">
        <button
          id="confirm-revoke-channel"
          type="button"
          className="button outline danger"
          disabled={action.pending}
          onClick={() =>
            void action.run(async () => {
              await api.revokeConnection(connection.id);
              reload();
            }, 'Integration revoked.')
          }
        >
          Revoke
        </button>
        <button type="button" className="button ghost" onClick={() => setConfirm(false)}>
          Cancel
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
    <div className="formActions">
      <button id="save-channel-connection" className="button primary" disabled={action.pending}>
        {action.pending ? 'Connecting…' : 'Save and connect'}
      </button>
      {connection && (
        <button
          id="disconnect-channel"
          type="button"
          className="button outline"
          disabled={action.pending || connection.state === 'disconnected'}
          onClick={() =>
            void action.run(async () => {
              await api.disconnect(connection.id);
              reload();
            }, 'Integration disconnected.')
          }
        >
          Disconnect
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
  const [target, setTarget] = useState(connection?.allowed_destination_ids[0] || '');
  const action = useAction();

  return (
    <section aria-labelledby="integration-heading">
      <ConnectionHeading provider={provider} connection={connection} />
      <Feedback error={action.error || connection?.last_error || ''} notice={action.notice} />
      <form
        id="channel-connection-form"
        className="formStack"
        onSubmit={(event) => {
          event.preventDefault();

          const ids = senderIds(allowList);

          if (!target.trim()) {
            action.setError(`Enter a target ${provider === 'discord' ? 'channel' : 'chat'} ID.`);

            return;
          }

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
                target_channel_id: target.trim(),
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
          label={provider === 'discord' ? 'Target channel ID' : 'Target chat ID'}
          errors={action.fields.target_channel_id}
        >
          <input
            id="connection-target-channel-id"
            required
            aria-invalid={!!action.fields.target_channel_id}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          />
        </Field>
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
