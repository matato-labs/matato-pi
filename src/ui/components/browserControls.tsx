import { Check, X } from 'lucide-react';

import { useEffect, useRef, useState, type RefObject } from 'react';

import type { BrowserDialog, BrowserInput } from '../../shared/browser.ts';

import type { BrowserViewer } from '../hooks/browserViewer.ts';

import { Action } from './actions.tsx';

type InputProps = {
  viewer: BrowserViewer;
  image: RefObject<HTMLImageElement | null>;
  enabled: boolean;
};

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
    <section
      className="absolute top-1/2 left-1/2 max-h-[90%] w-[calc(100%-2rem)] max-w-sm -translate-1/2 overflow-y-auto rounded-md border border-base-content/15 bg-base-100 p-3 text-sm shadow-lg"
      aria-label="Website dialog"
    >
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
