import { useState, type ReactNode } from 'react';

import { RotateCw, Save, Trash2, X } from 'lucide-react';

import { Link, useSearchParams } from 'react-router-dom';

import { api, thinkingLevels, type Configuration, type ThinkingLevel } from '../api.js';
import { useDesktopWorkspace } from '../components/workspaceSelector.js';
import { ConnectionsSettings } from './connectionsSettings.js';
import { ThemePicker } from '../components/theme.js';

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
      <div className="grid min-w-0 gap-6 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-10 [&>*]:min-w-0">
        <nav
          id="settings-navigation"
          className="flex flex-wrap gap-1 sm:sticky sm:top-8 sm:flex-col sm:self-start"
          aria-label="Settings"
        >
          {links.map((link) => (
            <Link
              key={link.key}
              className="block min-h-11 rounded-md px-3 py-2.5 text-sm text-muted wrap-anywhere hover:text-base-content aria-[current=page]:bg-base-content/10 aria-[current=page]:font-semibold aria-[current=page]:text-base-content"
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
              className="block min-h-11 rounded-md px-3 py-2.5 text-sm text-muted wrap-anywhere hover:text-base-content aria-[current=page]:bg-base-content/10 aria-[current=page]:font-semibold aria-[current=page]:text-base-content"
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
      <h2 className="mb-6 text-xl font-semibold">Settings</h2>
      <div className="mb-5">
        <ThemePicker />
      </div>
      <Feedback error={settings.error} />
      {settings.error && (
        <button
          type="button"
          className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
          title="Retry"
          aria-label="Retry"
          onClick={settings.reload}
        >
          <RotateCw size={12} aria-hidden="true" />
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
      className="flex flex-col gap-5"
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
        <p id="models-loading" className="text-muted" role="status">
          Loading models…
        </p>
      )}
      {models.error && (
        <p id="models-error" className="text-sm text-warning" role="status">
          Could not load available models from Pi.{' '}
          <button
            className="inline-flex size-8 items-center justify-center rounded-md bg-warning/10 text-warning hover:bg-warning/20 pointer-coarse:size-11"
            title="Retry"
            aria-label="Retry"
            type="button"
            onClick={models.reload}
          >
            <RotateCw size={12} aria-hidden="true" />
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
      <div className="flex flex-wrap items-center gap-3 pt-5">
        <button
          id="save-project-settings"
          className="inline-flex size-8 items-center justify-center rounded-md bg-primary text-primary-content hover:bg-primary/90 pointer-coarse:size-11"
          title="Save defaults"
          aria-label="Save defaults"
          aria-busy={action.pending}
          disabled={action.pending}
        >
          <Save size={12} aria-hidden="true" />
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
    <p
      id="secrets-unavailable"
      className="my-3 rounded-2xl bg-warning/10 px-4 py-3 text-warning wrap-anywhere"
      role="status"
    >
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
      <h2 className="mb-6 text-xl font-semibold">Secrets</h2>
      <Feedback error={resource.error || action.error} notice={action.notice} />
      {resource.error && (
        <button
          type="button"
          className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
          title="Retry"
          aria-label="Retry"
          onClick={resource.reload}
        >
          <RotateCw size={12} aria-hidden="true" />
        </button>
      )}
      {!resource.value && !resource.error && <Loading label="Loading secrets…" />}
      <SecretStorageNotice configured={resource.value?.configured} />
      <div id="saved-secrets" className="my-6 space-y-3 [&>p]:py-6">
        {resource.value?.secrets.length === 0 && (
          <p id="secrets-empty" className="text-muted">
            No secrets saved yet.
          </p>
        )}
        {resource.value?.secrets.map((secret) => (
          <div
            className="flex flex-wrap items-center justify-between gap-4 py-4 [&>div]:min-w-0"
            key={secret.key}
          >
            <div>
              <p className="font-mono wrap-anywhere">{secret.key}</p>
              <small className="text-xs text-muted">
                Configured · updated {secretUpdatedAt(secret.updated_at)}
              </small>
            </div>
            {deleting === secret.key ? (
              <div className="flex flex-wrap items-center gap-2">
                <span>Delete permanently?</span>
                <button
                  className="inline-flex size-8 items-center justify-center rounded-md bg-error/10 text-error hover:bg-error/20 pointer-coarse:size-11"
                  title="Delete"
                  aria-label="Delete"
                  aria-busy={action.pending}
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
                  <Trash2 size={12} aria-hidden="true" />
                </button>
                <button
                  className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
                  title="Cancel"
                  aria-label="Cancel"
                  type="button"
                  onClick={() => setDeleting(null)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            ) : (
              <button
                className="inline-flex size-8 items-center justify-center rounded-md bg-error/10 text-error hover:bg-error/20 pointer-coarse:size-11"
                title={`Delete ${secret.key}`}
                type="button"
                disabled={action.pending}
                aria-label={`Delete ${secret.key}`}
                onClick={() => setDeleting(secret.key)}
              >
                <Trash2 size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
