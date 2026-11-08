import { useContext, useRef, useState } from 'react';

import { ChevronDown, Monitor, RotateCw, Settings } from 'lucide-react';

import type { WorkspaceState } from '../../shared/desktop.ts';

import { Feedback, Field, useAction, useResource } from './common.tsx';
import { Action, ActionLink, SidebarActionsContext } from './actions.tsx';
import { ActionTooltip, useActionTooltip } from './actionTooltip.tsx';

const loadWorkspace = async (): Promise<WorkspaceState | null> =>
  window.desktop ? window.desktop.workspaces.state() : null;

export function useDesktopWorkspace() {
  return useResource(loadWorkspace);
}

function machineName(state: WorkspaceState | null, id: string | null | undefined) {
  return state?.targets.find((target) => target.id === id)?.name ?? 'Loading machine…';
}

function MachineStatus({
  state,
  connecting,
  error,
}: {
  state: WorkspaceState | null;
  connecting: string | null;
  error: string;
}) {
  const pendingId = connecting ?? state?.pendingId;
  const loadedName = machineName(state, state?.loadedId);
  let message = `Current machine: ${loadedName}.`;
  if (pendingId)
    message = `Connecting to ${machineName(state, pendingId)}… Still using ${loadedName}.`;
  else if (error) message = `Connection failed. Still using ${loadedName}.`;

  return (
    <p role="status" className={pendingId || error ? 'mb-1 text-xs text-muted' : 'sr-only'}>
      {message}
    </p>
  );
}

export function WorkspaceSelector() {
  const resource = useDesktopWorkspace();
  const action = useAction();
  const disclosure = useRef<HTMLDetailsElement>(null);
  const compact = useContext(SidebarActionsContext);
  const tip = useActionTooltip(compact, compact);
  const trigger = tip.anchor;
  const [connecting, setConnecting] = useState<string | null>(null);
  if (!window.desktop) return null;

  const state = resource.value;
  const failed = resource.error || action.error || state?.error || '';
  const close = () => {
    if (disclosure.current) disclosure.current.open = false;
    trigger.current?.focus();
  };
  const connect = (id: string) => {
    setConnecting(id);
    void action
      .run(async () => {
        try {
          const connected = await window.desktop?.workspaces.connect(id);
          if (connected?.loadedId === id && !connected.error) close();
        } finally {
          resource.reload();
        }
      })
      .finally(() => setConnecting(null));
  };

  return (
    <div className="relative min-w-0 flex-1">
      <MachineStatus state={state} connecting={connecting} error={failed} />
      <details
        ref={disclosure}
        className="shrink-0"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !disclosure.current?.open) return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
      >
        <WorkspaceTrigger
          compact={compact}
          tip={tip}
          pending={action.pending || !!state?.pendingId}
          label={machineName(state, state?.loadedId)}
        />
        <WorkspaceMenu
          resource={resource}
          pending={action.pending}
          error={failed}
          connect={connect}
          close={close}
        />
      </details>
      {tip.open && trigger.current && (
        <ActionTooltip
          anchor={trigger.current}
          label="Switch machine"
          onMouseEnter={tip.enter}
          onMouseLeave={tip.leave}
        />
      )}
    </div>
  );
}

function WorkspaceTrigger({
  compact,
  tip,
  pending,
  label,
}: {
  compact: boolean;
  tip: ReturnType<typeof useActionTooltip>;
  pending: boolean;
  label: string;
}) {
  return (
    <summary
      ref={tip.anchor}
      role="button"
      aria-label="Switch machine"
      aria-busy={pending}
      onMouseEnter={tip.enter}
      onMouseLeave={tip.leave}
      onFocus={tip.focus}
      onBlur={tip.blur}
      onKeyDown={tip.keyDown}
      className={`${compact ? 'w-11 min-w-11 p-0' : 'px-3'} flex min-h-11 max-w-full cursor-pointer list-none items-center justify-center gap-2 rounded-md text-muted hover:bg-base-content/5 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden`}
    >
      <Monitor size={18} aria-hidden="true" className="shrink-0" />
      {!compact && (
        <>
          <span className="max-w-32 truncate">{label}</span>
          <ChevronDown size={18} aria-hidden="true" className="shrink-0" />
        </>
      )}
    </summary>
  );
}

function WorkspaceMenu({
  resource,
  pending,
  error,
  connect,
  close,
}: {
  resource: ReturnType<typeof useDesktopWorkspace>;
  pending: boolean;
  error: string;
  connect: (id: string) => void;
  close: () => void;
}) {
  const state = resource.value;

  return (
    <div className="absolute left-0 bottom-full z-30 mb-2 w-60 max-w-full rounded-md bg-base-200 p-4 shadow-lg">
      <p className="mb-3 text-sm text-muted">
        Switch the workspace used for conversations, bots, and settings.
      </p>
      <Field label="Workspace">
        <select
          className="w-full min-w-0 rounded-lg bg-base-100 px-3 py-2 text-sm text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45 [&>option]:bg-base-100"
          value={state?.loadedId ?? ''}
          disabled={!state || pending || !!state.pendingId}
          onChange={(event) => connect(event.target.value)}
        >
          {!state && <option value="">Loading workspaces…</option>}
          {state?.targets.map((target) => (
            <option key={target.id} value={target.id}>
              {target.name}
            </option>
          ))}
        </select>
      </Field>
      <Feedback error={error} />
      <ConnectionManagement state={state} close={close} />
      {resource.error && (
        <Action label="Retry workspace list" icon={RotateCw} onClick={resource.reload} />
      )}
    </div>
  );
}

function ConnectionManagement({
  state,
  close,
}: {
  state: WorkspaceState | null;
  close: () => void;
}) {
  if (!state) return null;
  if (!state.local)
    return (
      <p className="mt-3 text-sm text-muted">Switch to Local to manage desktop connections.</p>
    );

  return (
    <ActionLink
      to="/settings?section=connections"
      label="Manage connections"
      icon={Settings}
      onClick={close}
    />
  );
}
