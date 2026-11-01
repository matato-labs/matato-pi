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
    <div className="workspaceSelector">
      <Field label="Workspace">
        <select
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
        <button type="button" className="textButton" onClick={resource.reload}>
          Retry workspace list
        </button>
      )}
    </div>
  );
}
