import { useState } from 'react';

import { Save, X } from 'lucide-react';

import { api } from '../api.ts';
import type { Secret } from '../apiTypes.ts';
import { Action } from '../components/actions.tsx';
import { Feedback, Field, useAction } from '../components/common.tsx';
import { useUnsavedFormWarning } from '../hooks/useFormDraft.ts';

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** Save a new secret without persisting drafts or revealing stored values. */
export function SecretForm({ secrets, reload }: { secrets: Array<Secret>; reload: () => void }) {
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [replacing, setReplacing] = useState<string | null>(null);
  const action = useAction();

  useUnsavedFormWarning(!!value && !action.pending);

  const save = () => {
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
    if (secrets.some((secret) => secret.key === name) && replacing !== name) {
      setReplacing(name);
      return;
    }
    void action.run(async () => {
      try {
        await api.putSecret(name, value, replacing === name);
      } catch {
        reload();
        throw new Error(
          'Could not save the secret. Unlock the server’s native OS credential service, refresh the list, and try again.',
        );
      }
      setValue('');
      setReplacing(null);
      reload();
    }, 'Secret saved');
  };

  return (
    <form
      id="secret-form"
      className="my-6 flex flex-col gap-5"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <h3 className="text-lg font-semibold">Add secret</h3>
      <Feedback error={action.error} notice={action.notice} />
      <SecretFields
        name={name}
        value={value}
        pending={action.pending}
        setName={(name) => {
          setName(name);
          setReplacing(null);
        }}
        setValue={(value) => {
          setValue(value);
          setReplacing(null);
        }}
      />
      <SecretSaveActions
        replacing={replacing === name ? name : null}
        pending={action.pending}
        cancel={() => {
          setReplacing(null);
          document.getElementById('secret-name')?.focus();
        }}
      />
    </form>
  );
}

function SecretFields({
  name,
  value,
  pending,
  setName,
  setValue,
}: {
  name: string;
  value: string;
  pending: boolean;
  setName: (name: string) => void;
  setValue: (value: string) => void;
}) {
  return (
    <>
      {' '}
      <Field
        label="Secret name"
        hint="Use the exact name, up to 255 characters. Spaces and Unicode are preserved."
      >
        <input
          id="secret-name"
          required
          value={name}
          disabled={pending}
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </Field>
      <SecretValueField value={value} pending={pending} setValue={setValue} />
    </>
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
      <Field
        label="Secret value"
        hint="Stored in the server’s native OS credential service. Existing values are never shown here. This value is not saved as a draft. Paste complete multiline values. Multiline paste replaces the whole value, even with a partial selection."
      >
        <input
          id="secret-value"
          type="password"
          autoComplete="new-password"
          autoCapitalize="none"
          required
          value={value.replace(/[\r\n]/g, '•')}
          readOnly={multiline}
          disabled={pending}
          spellCheck={false}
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
      <Action
        label="Clear secret value"
        icon={X}
        disabled={pending}
        onClick={() => {
          setValue('');
          document.getElementById('secret-value')?.focus();
        }}
      />
    </>
  );
}

function SecretSaveActions({
  replacing,
  pending,
  cancel,
}: {
  replacing: string | null;
  pending: boolean;
  cancel: () => void;
}) {
  if (replacing === null)
    return (
      <Action
        label="Save secret"
        icon={Save}
        type="submit"
        disabled={pending}
        aria-busy={pending}
      />
    );

  return (
    <div className="flex flex-wrap items-center gap-3">
      <p role="status">
        Replace {replacing}? The saved value will be lost. Dependent integrations may stop working.
      </p>
      <Action
        label="Replace secret"
        icon={Save}
        appearance="danger"
        type="submit"
        disabled={pending}
        aria-busy={pending}
      />
      <Action label="Cancel replacement" icon={X} autoFocus disabled={pending} onClick={cancel} />
    </div>
  );
}
