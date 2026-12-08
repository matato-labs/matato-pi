import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';

import { ArrowLeft, Check, Copy } from 'lucide-react';

import { ApiError } from '../apiRequest.ts';
import { type Model } from '../apiTypes.ts';
import { useChatError } from './chatError.tsx';
import { Action, ActionLink } from './actions.tsx';

/**
 * Track one form action with pending state and API validation feedback.
 * @returns Action status, feedback setters, and a guarded action runner.
 */
export function useAction() {
  const onError = useChatError();
  const [pending, setPending] = useState(false);
  const [error, updateError] = useState('');
  const setError = (message: string) => {
    updateError(message);
    if (message) onError?.(message);
  };
  const [notice, setNotice] = useState('');
  const [fields, setFields] = useState<Record<string, Array<string>>>({});

  /**
   * Run an action unless another action is pending, capturing failures as feedback.
   * @param action - Asynchronous operation to perform.
   * @param success - Notice shown after successful completion.
   * @returns Whether the operation completed successfully.
   */
  const run = async (action: () => Promise<void>, success = '') => {
    if (pending) return false;

    setPending(true);
    setError('');
    setNotice('');
    setFields({});

    try {
      await action();
      setNotice(success);

      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Request failed. Please try again.');

      if (reason instanceof ApiError) setFields(reason.fields);

      return false;
    } finally {
      setPending(false);
    }
  };

  return { pending, error, notice, fields, run, setError, setFields };
}

/**
 * Load a resource on mount and reload, ignoring results after cleanup.
 * @param loader - Stable asynchronous resource loader.
 * @returns The last value, load error, and reload trigger.
 */
export function useResource<T>(loader: () => Promise<T>) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  /**
   * Request another load while retaining the last successful value.
   * @returns Nothing.
   */
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    let cancelled = false;
    setError('');
    setLoading(true);
    loader()
      .then((value) => {
        if (cancelled) return;
        setValue(value);
        setUpdatedAt(Date.now());
      })
      .catch((error: Error) => {
        if (!cancelled) setError(error.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [loader, revision]);

  return { value, error, reload, loading, updatedAt };
}

/**
 * Announce error and success feedback with the appropriate live roles.
 * @param props - Optional error and notice text.
 * @returns Feedback paragraphs for nonempty messages.
 */
export function Feedback({ error, notice }: { error?: string; notice?: string }) {
  return (
    <>
      {error && (
        <p className="my-3 rounded-2xl bg-error/10 px-4 py-3 text-error wrap-anywhere" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p
          className="my-3 rounded-2xl bg-success/10 px-4 py-3 text-success wrap-anywhere"
          role="status"
        >
          {notice}
        </p>
      )}
    </>
  );
}

/**
 * Render the shared loading status and placeholder bars.
 * @param props - Optional accessible status label.
 * @returns The loading indicator.
 */
export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="py-6 text-muted" role="status">
      <span>{label}</span>
      <div className="mt-3 h-2.5 w-3/4 rounded-full bg-base-200" />
      <div className="mt-3 h-2.5 w-1/2 rounded-full bg-base-200" />
    </div>
  );
}

/**
 * Render a settings page with a return link and heading.
 * @param props - Page title, main element ID, return destination, and page content.
 * @returns The shared page layout.
 */
export function Page({
  title,
  id,
  children,
  back = { to: '/', label: 'Conversations' },
}: {
  title: string;
  id: string;
  children: ReactNode;
  back?: { to: string; label: string };
}) {
  return (
    <main id={id} className="min-h-dvh bg-base-300 px-5 py-6 text-base-content sm:px-10 sm:py-8">
      <div className="mx-auto w-full max-w-5xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <ActionLink label={back.label} icon={ArrowLeft} to={back.to} />
        </div>
        <h1 className="mt-5 mb-6 text-2xl font-semibold tracking-tight sm:mb-10 sm:text-3xl">
          {title}
        </h1>
        {children}
      </div>
    </main>
  );
}

function fieldControl(
  children: ReactElement<React.InputHTMLAttributes<HTMLInputElement>>,
  id: string,
  hintId?: string,
  errorId?: string,
) {
  const describedBy =
    [children.props['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined;
  const errorMessage =
    [children.props['aria-errormessage'], errorId].filter(Boolean).join(' ') || undefined;

  return cloneElement(children, {
    id,
    'aria-describedby': describedBy,
    'aria-errormessage': errorMessage,
    'aria-invalid': errorId ? true : children.props['aria-invalid'],
  });
}

/**
 * Label a form control and display its hint and validation messages.
 * @param props - Label, control content, optional hint, and field errors.
 * @returns The labeled field.
 */
export function Field({
  label,
  children,
  hint,
  errors,
}: {
  label: string;
  children: ReactElement<React.InputHTMLAttributes<HTMLInputElement>>;
  hint?: string;
  errors?: Array<string>;
}) {
  const generatedId = useId();
  const id = children.props.id || generatedId;
  const hintId = `${generatedId}-hint`;
  const errorId = `${generatedId}-error`;
  const hasErrors = !!errors?.length;

  return (
    <div className="flex min-w-0 flex-col gap-2 [&_input]:min-h-11 [&_select]:min-h-11 [&_textarea]:min-h-11 [&_[aria-invalid=true]]:bg-error/10">
      <label className="text-sm font-medium text-base-content" htmlFor={id}>
        {label}
      </label>
      {fieldControl(children, id, hint ? hintId : undefined, hasErrors ? errorId : undefined)}
      {hint && (
        <small id={hintId} className="text-xs leading-relaxed text-muted">
          {hint}
        </small>
      )}
      {hasErrors && (
        <div id={errorId}>
          {errors.map((message) => (
            <small className="block text-xs text-error" key={message}>
              {message}
            </small>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Render model choices while retaining an unavailable current model.
 * @param props - Available models, current provider/model ID, and default label.
 * @returns Select options including the default choice.
 */
export function ModelOptions({
  models,
  current,
  defaultLabel = 'Pi default',
}: {
  models: Array<Model>;
  current: string;
  defaultLabel?: string;
}) {
  return (
    <>
      <option value="">{defaultLabel}</option>
      {current && !models.some((model) => `${model.provider}/${model.id}` === current) && (
        <option value={current}>{current}</option>
      )}
      {models.map((model) => (
        <option key={`${model.provider}/${model.id}`} value={`${model.provider}/${model.id}`}>
          {model.name || model.id} ({model.provider})
        </option>
      ))}
    </>
  );
}

/**
 * Copy locally through the browser, including remote HTTP pages.
 * @param text - Text to copy.
 * @returns Completion of the write; rejects when clipboard access fails.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Browser policy can deny clipboard access even on secure pages.
    }
  }

  const focused = document.activeElement;
  const selection = window.getSelection();
  const ranges = Array.from({ length: selection?.rangeCount ?? 0 }, (_, index) =>
    selection!.getRangeAt(index).cloneRange(),
  );
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.append(field);

  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    if (selection && ranges.length) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
}

/**
 * Copy text and announce a temporary success or failure status.
 * @param props - Text to copy and optional accessible button label.
 * @returns The copy control and status announcement.
 */
export function CopyButton({ text, label = 'Copy message' }: { text: string; label?: string }) {
  const reportError = useChatError();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state === 'idle') return;

    const timer = setTimeout(() => setState('idle'), 2500);

    return () => clearTimeout(timer);
  }, [state]);

  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted">
      <Action
        label=""
        aria-label={label}
        icon={state === 'copied' ? Check : Copy}
        iconOnly
        onClick={() => {
          copyText(text)
            .then(() => setState('copied'))
            .catch(() => {
              if (reportError) {
                setState('idle');
                reportError('Could not copy. Select and copy the text.');
              } else setState('failed');
            });
        }}
      />
      <span role="status">
        {state === 'copied'
          ? 'Copied'
          : state === 'failed'
            ? 'Could not copy. Select and copy the text.'
            : ''}
      </span>
    </span>
  );
}
