import { useState, type FormEvent } from 'react';
import { RotateCw } from 'lucide-react';

import { api } from '../api.ts';
import type { Secret } from '../apiTypes.ts';
import { Action } from '../components/actions.tsx';
import { Feedback, Field, Loading, useResource } from '../components/common.tsx';
import { useUnsavedFormWarning } from '../hooks/useFormDraft.ts';
import { secretInput, SecretSaveActions, useSecretSave } from './secretForm.tsx';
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
            secrets={metadata.secrets}
            unavailable={secrets.loading || !!secrets.error}
            reload={secrets.reload}
          />
        )}
      </section>
    </SettingsLayout>
  );
}

function OpenAIKeyForm({
  secrets,
  unavailable,
  reload,
}: {
  secrets: Array<Secret>;
  unavailable: boolean;
  reload: () => void;
}) {
  const [hasValue, setHasValue] = useState(false);
  useUnsavedFormWarning(hasValue);
  const action = useSecretSave(
    keyName,
    secrets,
    reload,
    `Could not save ${keyName}. Check the server’s credential store and try again.`,
  );
  const verb = action.configured ? 'Replace' : 'Save';
  const [buttonLabel, accessibleLabel] = action.confirming
    ? ['Confirm replacement', 'Confirm OpenAI key replacement']
    : [`${verb} key`, `${verb} OpenAI key`];

  async function submitKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const value = new FormData(form).get(keyName);
    if (unavailable || typeof value !== 'string' || !value.trim()) return;
    if (await action.save(value, 'OpenAI key saved')) {
      form.reset();
      setHasValue(false);
    }
  }

  return (
    <form className="flex flex-col items-start gap-3" autoComplete="off" onSubmit={submitKey}>
      <div className="w-full">
        <Field
          label="OpenAI API key"
          hint={`${keyName} · ${action.configured ? 'Configured' : 'Not configured'}`}
        >
          <input
            {...secretInput}
            name={keyName}
            id={`voice-${keyName}`}
            disabled={action.pending}
            onChange={(event) => {
              setHasValue(!!event.target.value.trim());
              action.cancel();
            }}
          />
        </Field>
      </div>
      {action.confirming && (
        <p className="text-sm" role="status">
          Replace {keyName}? The saved value will be lost.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <SecretSaveActions
          action={action}
          label={buttonLabel}
          aria-label={accessibleLabel}
          disabled={!hasValue || unavailable}
        />
      </div>
      <Feedback error={action.error} notice={action.notice} />
    </form>
  );
}
