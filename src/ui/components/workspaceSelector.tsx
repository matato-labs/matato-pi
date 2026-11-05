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
  if (!window.desktop) return null;

  const state = resource.value;

  return (
    <div className="px-4 py-3">
      <Field label="Workspace">
        <select
          className="w-full min-w-0 rounded-lg bg-base-100 px-3 py-2 text-sm text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45 [&>option]:bg-base-100"
          value={state?.loadedId ?? state?.pendingId ?? ''}
          disabled={!state || action.pending}
          onChange={(event) => {
            const id = event.target.value;
            void action.run(async () => {
              await window.desktop?.workspaces.connect(id);
              resource.reload();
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
  );
}
