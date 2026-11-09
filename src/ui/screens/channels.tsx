import { useEffect, useRef, useState } from 'react';

import { PlugZap, RotateCw, ShieldOff, Unplug, X } from 'lucide-react';

import { Link, useSearchParams } from 'react-router-dom';

import { api } from '../api.ts';
import { type Connection, type Provider } from '../apiTypes.ts';

import { Feedback, Field, Loading, Page, useAction, useResource } from '../components/common.tsx';
import { Action } from '../components/actions.tsx';
import { useInvalidFocus } from '../hooks/useInvalidFocus.ts';
import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../hooks/useFormDraft.ts';

function useChannelStatus() {
  const resource = useResource(api.connections);

  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) resource.reload();
    };
    const timer = window.setInterval(refresh, 5000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [resource.reload]);

  return resource;
}

function restoreAllowList(value: DraftValue): { allowList: string } | null {
  return draftFields(value) &&
    typeof value.allowList === 'string' &&
    value.allowList.length <= 65536
    ? { allowList: value.allowList }
    : null;
}

function SecretStorageStatus({ configured, error }: { configured?: boolean; error: string }) {
  let message = 'Checking secret storage…';
  if (configured === true)
    message = 'Native credential service is reachable. Saving may require unlocking it.';
  else if (configured === false)
    message =
      'Secret storage is unavailable. Enable and unlock a persistent OS credential service for the server’s user account, including on headless servers. Then restart the server before saving a bot token.';
  else if (error)
    message = 'Could not check secret storage. Check Settings → Secrets before saving a token.';

  return (
    <p
      role="status"
      className={`mb-5 text-sm ${configured === false ? 'text-warning' : 'text-muted'}`}
    >
      {message}
    </p>
  );
}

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
  const resource = useChannelStatus();
  const settings = useResource(api.settings);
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
          <SecretStorageStatus
            configured={settings.value?.secrets_configured}
            error={settings.error}
          />
          <Feedback error={resource.error} />
          <p className="mb-2 text-sm text-muted" role="status">
            {resource.error ? 'Status refresh failed. Showing the last known status. ' : ''}
            {resource.loading ? 'Checking status… ' : ''}
            {resource.updatedAt
              ? `Last checked ${new Date(resource.updatedAt).toLocaleTimeString()}. `
              : ''}
            Status refreshes every 5 seconds while this page is visible.
          </p>
          <Action
            label={resource.error ? 'Retry' : 'Refresh status'}
            icon={RotateCw}
            aria-busy={resource.loading}
            disabled={resource.loading}
            onClick={resource.reload}
          />
          {resource.value ? (
            <ConnectionForm
              key={provider}
              provider={provider}
              connection={connection}
              reload={resource.reload}
              secretsConfigured={settings.value?.secrets_configured}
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
  const labels: Record<string, string> = {
    connected: 'Connected',
    connecting: 'Connecting…',
    disconnected: 'Disconnected',
    failed: 'Connection failed',
    error: 'Connection failed',
    blocked: 'Connection blocked',
  };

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
          {connection?.last_error
            ? 'Connection failed — needs attention'
            : labels[connection?.state || ''] || 'Not connected'}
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

function RevokeConnection({
  connection,
  action,
  reload,
}: {
  connection: Connection;
  action: ReturnType<typeof useAction>;
  reload: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (!confirm && restoreFocus.current) {
      trigger.current?.focus();
      restoreFocus.current = false;
    }
  }, [confirm]);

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
      <Action
        ref={trigger}
        id="revoke-channel"
        label="Revoke integration"
        icon={ShieldOff}
        appearance="danger"
        className="mt-8"
        disabled={action.pending}
        onClick={() => setConfirm(true)}
      />
    );

  return (
    <div className="mt-6 rounded-2xl bg-warning/10 px-4 py-3 text-warning wrap-anywhere">
      <p>
        Revoke this integration? Its saved credential and connection authority will be removed.
        Pending work will lose permission to send.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Action
          id="confirm-revoke-channel"
          label="Revoke"
          icon={ShieldOff}
          appearance="danger"
          aria-busy={action.pending}
          disabled={action.pending}
          onClick={() =>
            void action.run(async () => {
              await api.revokeConnection(connection.id);
              reload();
            }, 'Integration revoked.')
          }
        />
        <Action
          label="Cancel"
          icon={X}
          autoFocus
          disabled={action.pending}
          onClick={() => {
            restoreFocus.current = true;
            setConfirm(false);
          }}
        />
      </div>
    </div>
  );
}

function TokenField({
  provider,
  saved,
  token,
  setToken,
  errors,
}: {
  provider: Provider;
  saved: boolean;
  token: string;
  setToken: (value: string) => void;
  errors?: Array<string>;
}) {
  const help =
    provider === 'telegram'
      ? 'Get your token from @BotFather in Telegram.'
      : 'Get your token from the Bot page in the Discord Developer Portal.';

  return (
    <Field
      label="Bot token"
      errors={errors}
      hint={`${help} Saved tokens use the server’s native OS credential service. Unsaved tokens stay only in this form and are not recovered after you leave.`}
    >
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
  disabled,
}: {
  connection?: Connection;
  action: ReturnType<typeof useAction>;
  reload: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 pt-5">
      <Action
        id="save-channel-connection"
        type="submit"
        label="Save and connect"
        icon={PlugZap}
        appearance="primary"
        aria-busy={action.pending}
        disabled={action.pending || disabled}
      />
      {connection && (
        <Action
          id="disconnect-channel"
          label="Disconnect"
          icon={Unplug}
          aria-busy={action.pending}
          disabled={action.pending || connection.state === 'disconnected'}
          onClick={() =>
            void action.run(async () => {
              await api.disconnect(connection.id);
              reload();
            }, 'Integration disconnected.')
          }
        />
      )}
    </div>
  );
}

function AllowListField({
  provider,
  value,
  setValue,
  errors,
}: {
  provider: Provider;
  value: string;
  setValue: (value: string) => void;
  errors?: Array<string>;
}) {
  return (
    <Field
      label="Allow list"
      errors={errors}
      hint={
        provider === 'discord'
          ? 'Only listed senders may use this bot. In Discord, turn on User Settings → Advanced → Developer Mode. Right-click your profile and select Copy User ID. Use one exact user ID per line, not a server or channel ID.'
          : 'Only listed senders may use this bot. In Telegram Desktop, open Settings → Advanced → Export Telegram data and choose Machine-readable JSON. Find personal_information.user_id in result.json. Use one numeric user ID per line, not @username or a chat ID.'
      }
    >
      <textarea
        id="connection-allow-list"
        rows={5}
        maxLength={65536}
        required
        placeholder="One user ID per line"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
    </Field>
  );
}

function ChannelDraftFeedback({ token, recovered }: { token: string; recovered: boolean }) {
  return (
    <>
      {token && (
        <p role="status" className="text-sm text-warning">
          Unsaved token. Save before leaving; tokens cannot be recovered.
        </p>
      )}
      {recovered && (
        <p role="status" className="text-sm text-muted">
          Recovered your unsaved allow list. Enter the token again if needed.
        </p>
      )}
    </>
  );
}

function ProviderSetup({ provider }: { provider: Provider }) {
  return (
    <section className="mb-6 text-sm" aria-label="Setup steps">
      <h3 className="mb-2 font-semibold">Before you connect</h3>
      {provider === 'telegram' ? (
        <ol className="list-decimal space-y-2 pl-5">
          <li>Create a bot with @BotFather in Telegram and copy its token.</li>
          <li>Enter the token and your Telegram user ID below, then select Save and connect.</li>
          <li>
            Open your bot in Telegram and send the first message. Bots cannot start a private chat
            with you.
          </li>
        </ol>
      ) : (
        <ol className="list-decimal space-y-2 pl-5">
          <li>
            Create an application in the Discord Developer Portal. Open Bot, copy the bot token, and
            enable Message Content Intent.
          </li>
          <li>
            Use the application’s bot installation or OAuth2 invite URL to add the bot to your
            server. Allow it to view channels, send messages, read message history, and add
            reactions where you will use it.
          </li>
          <li>
            Enter the token and your Discord user ID below, select Save and connect, then send the
            bot a message.
          </li>
        </ol>
      )}
      <p className="mt-3 text-muted">
        Saving creates a workspace bot for this channel, or keeps its existing bot association.
      </p>
    </section>
  );
}

interface ConnectionFormProps {
  provider: Provider;
  connection?: Connection;
  reload: () => void;
  secretsConfigured?: boolean;
}

function ConnectionForm({ provider, connection, reload, secretsConfigured }: ConnectionFormProps) {
  const [token, setToken] = useState('');
  const draft = useFormDraft(
    `channel:${provider}`,
    { allowList: connection?.allowed_sender_ids.join('\n') || '' },
    restoreAllowList,
  );
  const allowList = draft.value.allowList;
  useUnsavedFormWarning(!!token || (draft.dirty && !draft.available));
  const action = useAction();
  useInvalidFocus(action.fields, 'channel-connection-form');
  if (!draft.ready) return <Loading label="Loading channel draft…" />;

  return (
    <section aria-labelledby="integration-heading">
      <ConnectionHeading provider={provider} connection={connection} />
      <ProviderSetup provider={provider} />
      <Feedback error={action.error || connection?.last_error || ''} notice={action.notice} />
      <form
        id="channel-connection-form"
        className="flex flex-col gap-5"
        onChange={() => {
          action.setFields({});
          action.setError('');
        }}
        onSubmit={(event) => {
          event.preventDefault();

          const ids = senderIds(allowList);

          const submittedToken = token;

          if (!ids.length || ids.some((id) => id.includes('*'))) {
            action.setError('');
            action.setFields({
              allowed_sender_ids: ['Enter at least one exact user ID. Wildcards are not allowed.'],
            });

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

            setToken((current) => (current === submittedToken ? '' : current));
            draft.clear({ allowList });
            try {
              if (result.connection.state !== 'connected') await api.connect(result.connection.id);
            } finally {
              reload();
            }
          }, 'Integration connected.');
        }}
      >
        <ChannelDraftFeedback token={token} recovered={draft.recovered} />
        <TokenField
          provider={provider}
          saved={connection?.credentials_configured ?? !!connection}
          token={token}
          setToken={setToken}
          errors={action.fields.bot_token}
        />
        <AllowListField
          provider={provider}
          value={allowList}
          setValue={(allowList) => draft.setValue({ allowList })}
          errors={action.fields.allowed_sender_ids}
        />
        <p className="text-sm text-muted">
          Disconnect stops this connection but retains its saved token. Revoke integration removes
          the saved token and connection authority.
        </p>
        <ConnectionActions
          connection={connection}
          action={action}
          reload={reload}
          disabled={secretsConfigured === false}
        />
      </form>
      {connection && <RevokeConnection connection={connection} action={action} reload={reload} />}
    </section>
  );
}
