import { useEffect, useRef, useState, type ReactNode } from 'react';

import { PlugZap, RotateCw, Save, Trash2, X } from 'lucide-react';

import { Link, useSearchParams } from 'react-router-dom';

import { api } from '../api.ts';
import { thinkingLevels, type Configuration, type ThinkingLevel } from '../apiTypes.ts';
import {
  Feedback,
  Field,
  Loading,
  ModelOptions,
  Page,
  useAction,
  useResource,
} from '../components/common.tsx';
import { useDesktopWorkspace } from '../components/workspaceSelector.tsx';
import { ConnectionsSettings } from './connectionsSettings.tsx';
import { SecretForm } from './secretForm.tsx';
import { ThemePicker } from '../components/theme.tsx';
import { NotificationSettings } from '../components/notificationSettings.tsx';
import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../hooks/useFormDraft.ts';

import { Action, ActionLink } from '../components/actions.tsx';
import { useInvalidFocus } from '../hooks/useInvalidFocus.ts';

const timezones = Intl.supportedValuesOf('timeZone');

function restoreDefaults(value: DraftValue): Configuration | null {
  if (
    !draftFields(value) ||
    !(value.model === null || (typeof value.model === 'string' && value.model.length <= 512)) ||
    !thinkingLevels.includes(value.thinking_level as ThinkingLevel) ||
    typeof value.timezone !== 'string' ||
    value.timezone.length > 255
  )
    return null;
  return {
    model: value.model,
    thinking_level: value.thinking_level as ThinkingLevel,
    timezone: value.timezone,
  };
}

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
      <div className="mb-10">
        <h2 className="mb-3 text-xl font-semibold">Appearance — this device</h2>
        <p className="mb-4 text-sm text-muted">Theme changes save immediately on this device.</p>
        <ThemePicker />
      </div>
      <NotificationSettings />
      <h2 className="mb-3 text-xl font-semibold">Bot defaults — this workspace</h2>
      <p className="mb-6 text-sm text-muted">
        Save defaults to apply them to bots in this workspace unless a bot has its own overrides.
      </p>
      <Feedback error={settings.error} />
      {settings.error && <Action label="Retry" icon={RotateCw} onClick={settings.reload} />}
      {settings.value ? (
        <DefaultsForm initial={settings.value.configuration} />
      ) : (
        !settings.error && <Loading label="Loading settings…" />
      )}
    </section>
  );
}

function DefaultsForm({ initial }: { initial: Configuration }) {
  const draft = useFormDraft('settings:defaults', initial, restoreDefaults);
  const { value, setValue } = draft;
  useUnsavedFormWarning(draft.dirty && !draft.available);
  const models = useResource(api.models);
  const action = useAction();
  useInvalidFocus(action.fields, 'project-settings-form');
  if (!draft.ready) return <Loading label="Loading settings draft…" />;

  return (
    <form
      id="project-settings-form"
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => {
          await api.saveSettings(value);
          draft.clear(value);
        }, 'Project defaults saved');
      }}
    >
      <Feedback error={action.error} notice={action.notice} />
      {draft.recovered && (
        <p role="status" className="text-sm text-muted">
          Recovered your unsaved settings draft.
        </p>
      )}
      {draft.dirty && !draft.available && (
        <p role="status" className="text-sm text-warning">
          Draft storage is unavailable. Keep this form open until you save.
        </p>
      )}
      <DefaultsModel
        value={value}
        setValue={setValue}
        models={models}
        errors={action.fields.model}
      />
      <Field
        label="Thinking level"
        errors={action.fields.thinking_level}
        hint="Controls reasoning effort on supported models. Higher levels can take longer and use more tokens."
      >
        <select
          aria-invalid={!!action.fields.thinking_level}
          id="configuration-thinking"
          aria-label="Thinking level"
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
      <Field
        label="Timezone"
        errors={action.fields.timezone}
        hint="Used to schedule automations. Use an IANA timezone, such as Europe/Berlin, so schedules follow local daylight saving changes."
      >
        <input
          id="configuration-timezone"
          list="timezone-suggestions"
          aria-label="Timezone"
          value={value.timezone}
          aria-invalid={!!action.fields.timezone}
          placeholder="Europe/Berlin"
          maxLength={255}
          required
          onChange={(event) => setValue({ ...value, timezone: event.target.value })}
        />
      </Field>
      <datalist id="timezone-suggestions">
        {timezones.map((timezone) => (
          <option key={timezone} value={timezone} />
        ))}
        <option value="UTC" />
      </datalist>
      <div className="flex flex-wrap items-center gap-3 pt-5">
        <Action
          id="save-project-settings"
          type="submit"
          label="Save defaults"
          icon={Save}
          appearance="primary"
          aria-busy={action.pending}
          disabled={action.pending}
        />
      </div>
    </form>
  );
}

function DefaultsModel({
  value,
  setValue,
  models,
  errors,
}: {
  value: Configuration;
  setValue: (value: Configuration) => void;
  models: ReturnType<typeof useResource<{ models: Array<import('../apiTypes.ts').Model> }>>;
  errors?: Array<string>;
}) {
  return (
    <>
      <Field label="Model" errors={errors}>
        <select
          aria-invalid={!!errors}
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
          <Action label="Retry" icon={RotateCw} onClick={models.reload} />
        </p>
      )}
    </>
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
      Secret storage is unavailable. Enable and unlock a persistent OS credential service for the
      server’s user account, including on headless servers. Then restart the server.
    </p>
  );
}

function Secrets() {
  const resource = useResource(api.secrets);
  const action = useAction();
  const [deleting, setDeleting] = useState<string | null>(null);
  const restoreFocus = useRef<string | null>(null);

  useEffect(() => {
    if (!deleting && restoreFocus.current) {
      document.getElementById(restoreFocus.current)?.focus();
      restoreFocus.current = null;
    }
  }, [deleting]);

  return (
    <section id="settings-secrets">
      <h2 id="secrets-heading" tabIndex={-1} className="mb-3 text-xl font-semibold">
        Secrets
      </h2>
      <p className="mb-3 text-sm text-muted">
        For speech, save the API key for each provider you use. By default, dictation uses{' '}
        <code>GROQ_API_KEY</code> and Listen uses <code>OPENAI_API_KEY</code>. Each provider
        receives only the recording or reply text for the action you select.
      </p>
      <ActionLink to="/settings/channels" label="Channels" icon={PlugZap} />
      <Feedback error={resource.error || action.error} notice={action.notice} />
      {resource.error && <Action label="Retry" icon={RotateCw} onClick={resource.reload} />}
      {!resource.value && !resource.error && <Loading label="Loading secrets…" />}
      <SecretStorageNotice configured={resource.value?.configured} />
      {resource.value?.configured && !resource.error && (
        <SecretForm secrets={resource.value.secrets} reload={resource.reload} />
      )}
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
                <p>Delete {secret.key} permanently? Dependent integrations may stop working.</p>
                <Action
                  label="Delete"
                  icon={Trash2}
                  appearance="danger"
                  aria-busy={action.pending}
                  disabled={action.pending}
                  onClick={() =>
                    void action.run(async () => {
                      await api.deleteSecret(secret.key);
                      restoreFocus.current = 'secrets-heading';
                      setDeleting(null);
                      resource.reload();
                    }, 'Secret deleted')
                  }
                />
                <Action
                  label="Cancel"
                  icon={X}
                  autoFocus
                  disabled={action.pending}
                  onClick={() => {
                    restoreFocus.current = `delete-secret-${secret.key}`;
                    setDeleting(null);
                  }}
                />
              </div>
            ) : (
              <Action
                id={`delete-secret-${secret.key}`}
                label={`Delete ${secret.key}`}
                icon={Trash2}
                appearance="danger"
                disabled={action.pending}
                onClick={() => setDeleting(secret.key)}
              />
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
