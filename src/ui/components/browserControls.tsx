import { Check, Send, X } from 'lucide-react';

import { useEffect, useRef, useState, type RefObject } from 'react';

import type { BrowserDialog, BrowserInput } from '../../shared/browser.ts';

import type { BrowserViewer } from '../hooks/browserViewer.ts';

import { Action } from './actions.tsx';

type InputProps = {
  viewer: BrowserViewer;
  image: RefObject<HTMLImageElement | null>;
  enabled: boolean;
};

export function BrowserText({ viewer, image, enabled }: InputProps) {
  const buffer = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!enabled && buffer.current) buffer.current.value = '';
  }, [enabled]);

  return (
    <form
      className="flex items-end gap-2 px-4 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        const field = buffer.current;
        const rect = image.current?.getBoundingClientRect();
        if (!field || !rect || !viewer.canInput()) return;
        const text = field.value;
        field.value = '';
        viewer.input({ kind: 'text', text }, rect);
      }}
    >
      <label className="min-w-0 flex-1 text-xs text-muted">
        Text for the selected page field
        <input
          ref={buffer}
          data-browser-input="true"
          type="password"
          autoComplete="off"
          maxLength={4096}
          disabled={!enabled}
          className="mt-1 min-h-11 w-full rounded-md bg-base-200 px-3 text-sm text-base-content focus-visible:outline-2 focus-visible:outline-primary"
          onKeyDown={(event) => event.stopPropagation()}
          onCompositionStart={(event) => {
            event.currentTarget.value = '';
          }}
          onCompositionEnd={(event) => {
            event.currentTarget.value = '';
          }}
        />
      </label>
      <Action type="submit" label="Send text to page" icon={Send} disabled={!viewer.canInput()} />
    </form>
  );
}

export function BrowserDialogControls({
  dialog,
  viewer,
  image,
  enabled,
}: InputProps & { dialog: BrowserDialog }) {
  const prompt = useRef<HTMLInputElement>(null);
  const submitted = useRef(false);
  const [answered, setAnswered] = useState(false);

  const answer = (accept: boolean) => {
    const rect = image.current?.getBoundingClientRect();
    if (submitted.current || !rect || rect.width <= 0 || !viewer.canDecideDialog()) return;
    submitted.current = true;
    setAnswered(true);
    const input: BrowserInput =
      dialog.type === 'prompt' && accept
        ? { kind: 'dialog', dialogId: dialog.id, accept, text: prompt.current?.value ?? '' }
        : { kind: 'dialog', dialogId: dialog.id, accept };
    if (prompt.current) prompt.current.value = '';
    viewer.input(input, rect);
  };

  useEffect(() => {
    if (!enabled && prompt.current) prompt.current.value = '';
  }, [enabled]);

  return (
    <section className="mx-4 rounded-md bg-base-200 p-3 text-sm" aria-label="Website dialog">
      <p className="whitespace-pre-wrap wrap-anywhere">{dialog.message}</p>
      {dialog.type === 'prompt' && (
        <label className="mt-2 block text-xs text-muted">
          Dialog response
          <input
            ref={prompt}
            data-browser-input="true"
            type="password"
            defaultValue={dialog.defaultValue}
            maxLength={4096}
            autoComplete="off"
            disabled={!enabled || answered}
            className="mt-1 min-h-11 w-full rounded-md bg-base-100 px-3 text-base-content"
          />
        </label>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Action
          label="Accept website dialog"
          icon={Check}
          disabled={answered || !viewer.canDecideDialog()}
          onClick={() => answer(true)}
        />
        <Action
          label="Dismiss website dialog"
          icon={X}
          disabled={answered || !viewer.canDecideDialog()}
          onClick={() => answer(false)}
        />
      </div>
    </section>
  );
}
