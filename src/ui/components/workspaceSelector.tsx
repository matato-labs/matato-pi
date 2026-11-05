import { useRef } from 'react';

import { Monitor } from 'lucide-react';

import type { WorkspaceState } from '../../shared/desktop.js';

import { Feedback, Field, useAction, useResource } from './common.js';

const loadWorkspace = async (): Promise<WorkspaceState | null> =>
  window.desktop ? window.desktop.workspaces.state() : null;

export function useDesktopWorkspace() {
  return useResource(loadWorkspace);
}

export function WorkspaceSelector() {
  const resource = useDesktopWorkspace();
  const action = useAction();
  const disclosure = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  if (!window.desktop) return null;

  const state = resource.value;
  const close = () => {
    if (disclosure.current) disclosure.current.open = false;
    trigger.current?.focus();
  };

  return (
    <details
      ref={disclosure}
      className="relative shrink-0"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !disclosure.current?.open) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <summary
        ref={trigger}
        role="button"
        aria-label="Switch machine"
        title="Switch machine"
        className="flex size-11 cursor-pointer list-none items-center justify-center rounded-md text-muted hover:bg-base-content/10 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden"
      >
        <Monitor size={18} aria-hidden="true" />
      </summary>
      <div className="absolute -left-12 bottom-full z-30 mb-2 w-60 max-w-[calc(100vw-2rem)] rounded-md bg-base-200 p-4 shadow-lg">
        <Field label="Workspace">
          <select
            className="w-full min-w-0 rounded-lg bg-base-100 px-3 py-2 text-sm text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45 [&>option]:bg-base-100"
            value={state?.loadedId ?? state?.pendingId ?? ''}
            disabled={!state || action.pending}
            onChange={(event) => {
              const id = event.target.value;
              void action.run(async () => {
                const connected = await window.desktop?.workspaces.connect(id);
                resource.reload();
                if (connected?.loadedId === id && !connected.error) close();
              });
            }}
          >
            {!state && <option value="">Loading workspaces…</option>}
            {state?.targets.map((target) => (
              <option key={target.id} value={target.id}>
                {target.name}
              </option>
            ))}
          </select>
        </Field>
        <Feedback error={resource.error || action.error || state?.error || ''} />
        {resource.error && (
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded p-1 text-xs text-muted hover:text-base-content hover:underline hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            onClick={resource.reload}
          >
            Retry workspace list
          </button>
        )}
      </div>
    </details>
  );
}
