import { useState, type ComponentProps } from 'react';

import { Save, X } from 'lucide-react';

import { api } from '../api.ts';
import { ApiError } from '../apiRequest.ts';
import type { Secret } from '../apiTypes.ts';
import { Action } from '../components/actions.tsx';
import { Feedback, Field, useAction } from '../components/common.tsx';
import { useUnsavedFormWarning } from '../hooks/useFormDraft.ts';

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

export const secretInput = {
  type: 'password',
  autoComplete: 'new-password',
  autoCapitalize: 'none',
  required: true,
  spellCheck: false,
} as const;

/** Both editors require fresh confirmation and discard credential-store error details. */
export function useSecretSave(
  name: string,
  secrets: Array<Secret>,
  reload: () => void,
  failure = 'Could not save the secret. Unlock the server’s native OS credential service, refresh the list, and try again.',
) {
  const action = useAction();
  const [replacement, setReplacement] = useState<string | null>(null);
  const configured = secrets.some((secret) => secret.key === name);
  const confirming = configured && replacement === name;
  const cancel = () => setReplacement(null);

  async function save(value: string, notice: string) {
    if (action.pending) return false;
    if (configured && !confirming) {
      setReplacement(name);
      return false;
    }

    return action.run(async () => {
      try {
        await api.putSecret(name, value, confirming);
      } catch (error) {
        if (error instanceof ApiError && error.status === 412)
          throw new Error(`${name} already exists. Confirm replacement to change it.`);
        throw new Error(failure);
      } finally {
        cancel();
        reload();
      }
    }, notice);
  }

  return { ...action, configured, confirming, cancel, save };
}

/** Save a new secret without persisting drafts or revealing stored values. */
export function SecretForm({ secrets, reload }: { secrets: Array<Secret>; reload: () => void }) {
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const action = useSecretSave(name, secrets, reload);
  const changeValue = (text: string) => {
    setValue(text);
    action.cancel();
  };

  useUnsavedFormWarning(!!value && !action.pending);

  const save = async () => {
    if (action.pending) return;
    if (!name || [...segmenter.segment(name)].length > 255) {
      action.setError('Enter a name from 1 to 255 characters.');
      document.getElementById('secret-name')?.focus();
      return;
    }
    if (!value.trim() || [...segmenter.segment(value)].length > 16_384) {
      action.setError('Enter a secret value from 1 to 16,384 characters.');
      document.getElementById('secret-value')?.focus();
      return;
    }
    if (await action.save(value, 'Secret saved')) setValue('');
  };

  const buttons = (
    <SecretSaveActions
      action={action}
      label={action.confirming ? 'Replace secret' : 'Save secret'}
      cancel={() => {
        action.cancel();
        document.getElementById('secret-name')?.focus();
      }}
    />
  );

  return (
    <form
      id="secret-form"
      className="my-6 flex flex-col gap-5"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3 className="text-lg font-semibold">Add secret</h3>
      <Feedback error={action.error} notice={action.notice} />
      <Field label="Secret name">
        <input
          id="secret-name"
          required
          value={name}
          disabled={action.pending}
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => {
            setName(event.target.value);
            action.cancel();
          }}
        />
      </Field>
      <SecretValueField value={value} pending={action.pending} setValue={changeValue} />
      <div className="flex flex-wrap items-center gap-2">
        <Action
          label="Clear secret value"
          icon={X}
          disabled={action.pending}
          onClick={() => {
            changeValue('');
            document.getElementById('secret-value')?.focus();
          }}
        />
        {action.confirming ? (
          <div className="flex w-full flex-wrap items-center gap-3">
            <p role="status">
              Replace {name}? The saved value will be lost. Dependent integrations may stop working.
            </p>
            {buttons}
          </div>
        ) : (
          buttons
        )}
      </div>
    </form>
  );
}

function SecretValueField({
  value,
  pending,
  setValue,
}: {
  value: string;
  pending: boolean;
  setValue: (value: string) => void;
}) {
  const multiline = /[\r\n]/.test(value);

  return (
    <>
      <Field label="Secret value">
        <input
          id="secret-value"
          {...secretInput}
          value={value.replace(/[\r\n]/g, '•')}
          readOnly={multiline}
          disabled={pending}
          onChange={(event) => {
            if (!pending && !multiline) setValue(event.target.value);
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData('text/plain');
            if (pending || multiline || /[\r\n]/.test(pasted)) {
              event.preventDefault();
              if (!pending) setValue(pasted);
            }
          }}
        />
      </Field>
      {multiline && (
        <p className="text-sm text-muted">
          Multiline secret loaded. Paste another complete value to replace it, or clear it to enter
          a new value.
        </p>
      )}
    </>
  );
}

export function SecretSaveActions({
  action,
  cancel = action.cancel,
  ...button
}: Pick<ComponentProps<typeof Action>, 'label' | 'aria-label' | 'disabled'> & {
  action: ReturnType<typeof useSecretSave>;
  cancel?: () => void;
}) {
  return (
    <>
      <Action
        {...button}
        icon={Save}
        type="submit"
        appearance={action.confirming ? 'danger' : 'quiet'}
        aria-busy={action.pending}
      />
      {action.confirming && (
        <Action
          label="Cancel replacement"
          icon={X}
          autoFocus
          disabled={action.pending}
          onClick={cancel}
        />
      )}
    </>
  );
}
