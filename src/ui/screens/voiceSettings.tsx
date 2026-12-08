import { useState, type FormEvent } from 'react';
import { RotateCw, Save, X } from 'lucide-react';

import type { VoiceSettings } from '../../shared/speech.ts';
import { api } from '../api.ts';
import { ApiError } from '../apiRequest.ts';
import { Action } from '../components/actions.tsx';
import { Feedback, Field, Loading, useAction, useResource } from '../components/common.tsx';
import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../hooks/useFormDraft.ts';
import { SecretStorageNotice, SettingsLayout } from './settings.tsx';

const providers = {
  groq: { label: 'Groq', key: 'GROQ_API_KEY' },
  openai: { label: 'OpenAI', key: 'OPENAI_API_KEY' },
} satisfies Record<VoiceSettings['sttProvider'], { label: string; key: string }>;

function restoreProviders(value: DraftValue): VoiceSettings | null {
  if (!draftFields(value)) return null;
  const { sttProvider, ttsProvider } = value;
  if (sttProvider !== 'groq' && sttProvider !== 'openai') return null;
  if (ttsProvider !== 'groq' && ttsProvider !== 'openai') return null;
  return { sttProvider, ttsProvider };
}

export function VoiceSettingsScreen() {
  const settings = useResource(api.voiceSettings);

  return (
    <SettingsLayout section="voice">
      <section id="settings-voice">
        <h2 className="mb-3 text-xl font-semibold">Voice</h2>
        <p className="mb-6 text-sm text-muted">
          Choose which provider handles each voice action in this workspace.
        </p>
        <Feedback error={settings.error} />
        {settings.error && (
          <Action label="Retry voice settings" icon={RotateCw} onClick={settings.reload} />
        )}
        {settings.value ? (
          <ProviderForm initial={settings.value.voice} />
        ) : (
          !settings.error && <Loading label="Loading voice settings…" />
        )}
        <ProviderKeys />
      </section>
    </SettingsLayout>
  );
}

function ProviderForm({ initial }: { initial: VoiceSettings }) {
  const draft = useFormDraft('settings:voice', initial, restoreProviders);
  useUnsavedFormWarning(draft.dirty && !draft.available);
  const action = useAction();
  if (!draft.ready) return <Loading label="Loading voice settings…" />;

  return (
    <form
      className="flex flex-col items-start gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => {
          const { voice } = await api.saveVoiceSettings(draft.value);
          draft.clear(voice);
        }, 'Voice providers saved');
      }}
    >
      <Feedback error={action.error} notice={action.notice} />
      {draft.recovered && (
        <p role="status" className="text-sm text-muted">
          Recovered your unsaved voice settings.
        </p>
      )}
      <div className="grid w-full gap-5 lg:grid-cols-2">
        {(
          [
            [
              'sttProvider',
              'Dictation provider',
              'Dictation sends your microphone recording to this provider for transcription.',
            ],
            [
              'ttsProvider',
              'Listen provider',
              'Listen sends the text of the selected reply to this provider to create audio.',
            ],
          ] as const
        ).map(([field, label, hint]) => (
          <Field key={field} label={label} hint={hint} errors={action.fields[field]}>
            <select
              id={`voice-${field}`}
              value={draft.value[field]}
              disabled={action.pending}
              onChange={(event) => draft.setValue({ ...draft.value, [field]: event.target.value })}
            >
              {Object.entries(providers).map(([id, provider]) => (
                <option key={id} value={id}>
                  {provider.label}
                </option>
              ))}
            </select>
          </Field>
        ))}
      </div>
      <Action
        type="submit"
        label="Save providers"
        icon={Save}
        appearance="primary"
        disabled={!draft.dirty}
        aria-busy={action.pending}
      />
    </form>
  );
}

function ProviderKeys() {
  const secrets = useResource(api.secrets);
  const metadata = secrets.value;
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  useUnsavedFormWarning(Object.values(dirty).some(Boolean));

  return (
    <section className="mt-10">
      <h3 className="mb-2 text-lg font-semibold">Provider API keys</h3>
      <p className="mb-5 text-sm text-muted">
        Save a key for each provider you use. Keys stay in the server’s credential store. Saved
        values are never shown.
      </p>
      <Feedback error={secrets.error} />
      {secrets.error && <Action label="Retry API keys" icon={RotateCw} onClick={secrets.reload} />}
      {!secrets.value && !secrets.error && <Loading label="Checking API keys…" />}
      <SecretStorageNotice configured={secrets.value?.configured} />
      {metadata?.configured && (
        <div className="grid gap-6 lg:grid-cols-2">
          {Object.values(providers).map(({ label, key }) => (
            <ProviderKey
              key={key}
              label={label}
              name={key}
              configured={metadata.secrets.some((entry) => entry.key === key)}
              hasValue={!!dirty[key]}
              unavailable={secrets.loading || !!secrets.error}
              setDirty={(value) => setDirty((previous) => ({ ...previous, [key]: value }))}
              reload={secrets.reload}
            />
          ))}
        </div>
      )}
    </section>
  );
}

async function saveKey(name: string, value: string, replace: boolean) {
  try {
    await api.putSecret(name, value, replace);
  } catch (error) {
    if (error instanceof ApiError && error.status === 412)
      throw new Error(`${name} already exists. Confirm replacement to change it.`);
    throw new Error(`Could not save ${name}. Check the server’s credential store and try again.`);
  }
}

function ProviderKey({
  label,
  name,
  configured,
  unavailable,
  hasValue,
  setDirty,
  reload,
}: {
  label: string;
  name: string;
  configured: boolean;
  unavailable: boolean;
  hasValue: boolean;
  setDirty: (value: boolean) => void;
  reload: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const action = useAction();
  const verb = configured ? 'Replace' : 'Save';
  const [buttonLabel, accessibleLabel] = confirm
    ? ['Confirm replacement', `Confirm ${label} key replacement`]
    : [`${verb} key`, `${verb} ${label} key`];

  function submitKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const value = new FormData(form).get(name);
    if (unavailable || typeof value !== 'string' || !value.trim()) return;
    if (configured && !confirm) {
      setConfirm(true);
      return;
    }

    void action.run(async () => {
      try {
        await saveKey(name, value, configured);
        form.reset();
        setDirty(false);
      } finally {
        setConfirm(false);
        reload();
      }
    }, `${label} key saved`);
  }

  return (
    <form className="flex flex-col items-start gap-3" autoComplete="off" onSubmit={submitKey}>
      <div className="w-full">
        <Field
          label={`${label} API key`}
          hint={`${name} · ${configured ? 'Configured' : 'Not configured'}`}
        >
          <input
            type="password"
            name={name}
            id={`voice-${name}`}
            required
            autoComplete="new-password"
            autoCapitalize="none"
            spellCheck={false}
            disabled={action.pending}
            onChange={(event) => {
              setDirty(!!event.target.value.trim());
              setConfirm(false);
            }}
          />
        </Field>
      </div>
      {confirm && (
        <p className="text-sm" role="status">
          Replace {name}? The saved value will be lost.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Action
          type="submit"
          label={buttonLabel}
          aria-label={accessibleLabel}
          icon={Save}
          appearance={confirm ? 'danger' : 'quiet'}
          disabled={!hasValue || unavailable}
          aria-busy={action.pending}
        />
        {confirm && (
          <Action
            label="Cancel replacement"
            icon={X}
            autoFocus
            disabled={action.pending}
            onClick={() => setConfirm(false)}
          />
        )}
      </div>
      <Feedback error={action.error} notice={action.notice} />
    </form>
  );
}
