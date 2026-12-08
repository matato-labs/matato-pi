import { useState, type FormEvent } from 'react';
import { RotateCw, Save, X } from 'lucide-react';

import { api } from '../api.ts';
import { ApiError } from '../apiRequest.ts';
import { Action } from '../components/actions.tsx';
import { Feedback, Field, Loading, useAction, useResource } from '../components/common.tsx';
import { useUnsavedFormWarning } from '../hooks/useFormDraft.ts';
import { SecretStorageNotice, SettingsLayout } from './settings.tsx';

const keyName = 'OPENAI_API_KEY';

export function VoiceSettingsScreen() {
  const secrets = useResource(api.secrets);
  const metadata = secrets.value;

  return (
    <SettingsLayout section="voice">
      <section id="settings-voice">
        <h2 className="mb-3 text-xl font-semibold">Voice</h2>
        <Feedback error={secrets.error} />
        {secrets.error && <Action label="Retry API key" icon={RotateCw} onClick={secrets.reload} />}
        {!metadata && !secrets.error && <Loading label="Checking API key…" />}
        <SecretStorageNotice configured={metadata?.configured} />
        {metadata?.configured && (
          <OpenAIKeyForm
            configured={metadata.secrets.some((entry) => entry.key === keyName)}
            unavailable={secrets.loading || !!secrets.error}
            reload={secrets.reload}
          />
        )}
      </section>
    </SettingsLayout>
  );
}

async function saveKey(value: string, replace: boolean) {
  try {
    await api.putSecret(keyName, value, replace);
  } catch (error) {
    if (error instanceof ApiError && error.status === 412)
      throw new Error(`${keyName} already exists. Confirm replacement to change it.`);
    throw new Error(
      `Could not save ${keyName}. Check the server’s credential store and try again.`,
    );
  }
}

function OpenAIKeyForm({
  configured,
  unavailable,
  reload,
}: {
  configured: boolean;
  unavailable: boolean;
  reload: () => void;
}) {
  const [hasValue, setHasValue] = useState(false);
  useUnsavedFormWarning(hasValue);
  const [confirm, setConfirm] = useState(false);
  const action = useAction();
  const verb = configured ? 'Replace' : 'Save';
  const [buttonLabel, accessibleLabel] = confirm
    ? ['Confirm replacement', 'Confirm OpenAI key replacement']
    : [`${verb} key`, `${verb} OpenAI key`];

  function submitKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const value = new FormData(form).get(keyName);
    if (unavailable || typeof value !== 'string' || !value.trim()) return;
    if (configured && !confirm) {
      setConfirm(true);
      return;
    }

    void action.run(async () => {
      try {
        await saveKey(value, configured);
        form.reset();
        setHasValue(false);
      } finally {
        setConfirm(false);
        reload();
      }
    }, 'OpenAI key saved');
  }

  return (
    <form className="flex flex-col items-start gap-3" autoComplete="off" onSubmit={submitKey}>
      <div className="w-full">
        <Field
          label="OpenAI API key"
          hint={`${keyName} · ${configured ? 'Configured' : 'Not configured'}`}
        >
          <input
            type="password"
            name={keyName}
            id={`voice-${keyName}`}
            required
            autoComplete="new-password"
            autoCapitalize="none"
            spellCheck={false}
            disabled={action.pending}
            onChange={(event) => {
              setHasValue(!!event.target.value.trim());
              setConfirm(false);
            }}
          />
        </Field>
      </div>
      {confirm && (
        <p className="text-sm" role="status">
          Replace {keyName}? The saved value will be lost.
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
