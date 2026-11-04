import { useState, type ReactNode } from 'react';

import { Link, useSearchParams } from 'react-router-dom';

import { api, thinkingLevels, type Configuration, type ThinkingLevel } from '../api.js';
import { useDesktopWorkspace } from '../components/workspaceSelector.js';
import { ConnectionsSettings } from './connectionsSettings.js';

import {
  Feedback,
  Field,
  Loading,
  ModelOptions,
  Page,
  useAction,
  useResource,
} from '../components/common.js';

/**
 * Render project settings navigation around the active section.
 * @param props - Active section key and section content.
 * @returns The shared settings page with current navigation marked.
 */
export function SettingsLayout({ section, children }: { section: string; children: ReactNode }) {
  const workspace = useDesktopWorkspace();
  const links = [
    { key: 'general', label: 'Settings', path: '/settings' },
    { key: 'channels', label: 'Channels', path: '/settings/channels' },
    { key: 'secrets', label: 'Secrets', path: '/settings?section=secrets' },
    { key: 'diagnostics', label: 'Diagnostics', path: '/dashboard' },
  ];

  return (
    <Page id={section === 'secrets' ? 'project-secrets' : 'project-settings'} title="Settings">
      <div className="settingsGrid">
        <nav id="settings-navigation" className="settingsNav" aria-label="Settings">
          {links.map((link) => (
            <Link
              key={link.key}
              id={`settings-nav-${link.key}`}
              to={link.path}
              aria-current={section === link.key ? 'page' : undefined}
            >
              {link.label}
            </Link>
          ))}
          {workspace.value?.local && (
            <Link
              to="/settings?section=connections"
              aria-current={section === 'connections' ? 'page' : undefined}
            >
              Desktop connections
            </Link>
          )}
        </nav>
        <div>{children}</div>
      </div>
    </Page>
  );
}

/**
 * Select general defaults or secret management from the section query parameter.
 * @returns The selected project settings section.
 */
export function SettingsScreen() {
  const [params] = useSearchParams();
  const requested = params.get('section');
  const section = requested === 'secrets' || requested === 'connections' ? requested : 'general';

  return (
    <SettingsLayout section={section}>
      {section === 'connections' ? (
        <ConnectionsSettings />
      ) : section === 'secrets' ? (
        <Secrets />
      ) : (
        <GeneralSettings />
      )}
    </SettingsLayout>
  );
}

function GeneralSettings() {
  const settings = useResource(api.settings);

  return (
    <section id="settings-general">
      <h2>Settings</h2>
      <Feedback error={settings.error} />
      {settings.error && (
        <button type="button" className="button outline" onClick={settings.reload}>
          Retry
        </button>
      )}
      {settings.value ? (
        <DefaultsForm initial={settings.value.configuration} />
      ) : (
        !settings.error && <Loading label="Loading settings…" />
      )}
    </section>
  );
}

function DefaultsForm({ initial }: { initial: Configuration }) {
  const [value, setValue] = useState(initial);
  const models = useResource(api.models);
  const action = useAction();

  return (
    <form
      id="project-settings-form"
      className="formStack"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(() => api.saveSettings(value), 'Project defaults saved');
      }}
    >
      <Feedback error={action.error} notice={action.notice} />
      <Field label="Model" errors={action.fields.model}>
        <select
          aria-invalid={!!action.fields.model}
          id="configuration-model"
          value={value.model || ''}
          onChange={(event) => setValue({ ...value, model: event.target.value || null })}
        >
          <ModelOptions models={models.value?.models ?? []} current={value.model || ''} />
        </select>
      </Field>
      {!models.value && !models.error && (
        <p id="models-loading" className="muted" role="status">
          Loading models…
        </p>
      )}
      {models.error && (
        <p id="models-error" className="warningText" role="status">
          Could not load available models from Pi.{' '}
          <button className="textButton" type="button" onClick={models.reload}>
            Retry
          </button>
        </p>
      )}
      <Field label="Thinking level" errors={action.fields.thinking_level}>
        <select
          aria-invalid={!!action.fields.thinking_level}
          id="configuration-thinking"
          value={value.thinking_level}
          onChange={(event) =>
            setValue({ ...value, thinking_level: event.target.value as ThinkingLevel })
          }
        >
          {thinkingLevels.map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Timezone" errors={action.fields.timezone}>
        <input
          id="configuration-timezone"
          value={value.timezone}
          aria-invalid={!!action.fields.timezone}
          placeholder="Europe/Berlin"
          required
          onChange={(event) => setValue({ ...value, timezone: event.target.value })}
        />
      </Field>
      <div className="formActions">
        <button id="save-project-settings" className="button primary" disabled={action.pending}>
          {action.pending ? 'Saving…' : 'Save defaults'}
        </button>
      </div>
    </form>
  );
}

/**
 * Format a saved secret's update time consistently in UTC.
 * @param value - API timestamp accepted by the Date constructor.
 * @returns An English day, month, year, and minute label ending in UTC.
 */
export function secretUpdatedAt(value: string): string {
  return `${new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(new Date(value))} UTC`;
}

function SecretStorageNotice({ configured }: { configured?: boolean }) {
  if (configured !== false) return null;

  return (
    <p id="secrets-unavailable" className="feedback warning" role="status">
      Secret storage is unavailable. Set the deployment’s MATATO_PI_SECRETS_KEY to a base64-encoded
      32-byte key, then restart the server.
    </p>
  );
}

function Secrets() {
  const resource = useResource(api.secrets);
  const action = useAction();
  const [deleting, setDeleting] = useState<string | null>(null);

  return (
    <section id="settings-secrets">
      <h2>Secrets</h2>
      <Feedback error={resource.error || action.error} notice={action.notice} />
      {resource.error && (
        <button type="button" className="button outline" onClick={resource.reload}>
          Retry
        </button>
      )}
      {!resource.value && !resource.error && <Loading label="Loading secrets…" />}
      <SecretStorageNotice configured={resource.value?.configured} />
      <div id="saved-secrets" className="recordList">
        {resource.value?.secrets.length === 0 && (
          <p id="secrets-empty" className="muted">
            No secrets saved yet.
          </p>
        )}
        {resource.value?.secrets.map((secret) => (
          <div className="secretRow" key={secret.key}>
            <div>
              <p className="mono breakWords">{secret.key}</p>
              <small>Configured · updated {secretUpdatedAt(secret.updated_at)}</small>
            </div>
            {deleting === secret.key ? (
              <div className="actions">
                <span>Delete permanently?</span>
                <button
                  className="button outline small danger"
                  type="button"
                  disabled={action.pending}
                  onClick={() =>
                    void action.run(async () => {
                      await api.deleteSecret(secret.key);
                      setDeleting(null);
                      resource.reload();
                    }, 'Secret deleted')
                  }
                >
                  Delete
                </button>
                <button
                  className="button ghost small"
                  type="button"
                  onClick={() => setDeleting(null)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                className="button ghost small danger"
                type="button"
                disabled={action.pending}
                aria-label={`Delete ${secret.key}`}
                onClick={() => setDeleting(secret.key)}
              >
                Delete
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
