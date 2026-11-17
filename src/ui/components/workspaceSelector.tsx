import { useContext, useEffect, useRef, useState } from 'react';

import { ChevronDown, Monitor, RotateCw } from 'lucide-react';

import type { WorkspaceState } from '../../shared/desktop.ts';

import { Feedback, useAction, useResource } from './common.tsx';
import { Action, SidebarActionsContext } from './actions.tsx';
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
  const recoverFocus = useRef(false);

  useEffect(() => {
    if (!recoverFocus.current || connecting || action.pending || resource.value?.pendingId) return;
    recoverFocus.current = false;
    if (disclosure.current?.open && document.activeElement === document.body)
      disclosure.current.querySelector<HTMLInputElement>('input:checked:not(:disabled)')?.focus();
  }, [connecting, action.pending, resource.value?.pendingId]);

  if (!window.desktop) return null;

  const state = resource.value;
  const failed = resource.error || action.error || state?.error || '';
  const close = () => {
    if (!disclosure.current?.open) return;
    const focused = document.activeElement;
    disclosure.current.open = false;
    if (focused === document.body || disclosure.current.contains(focused)) trigger.current?.focus();
  };
  const connect = (id: string) => {
    recoverFocus.current = true;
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
}: {
  resource: ReturnType<typeof useDesktopWorkspace>;
  pending: boolean;
  error: string;
  connect: (id: string) => void;
}) {
  const state = resource.value;

  return (
    <div className="absolute left-0 bottom-full z-30 mb-2 w-60 max-w-[calc(100vw-5rem)] rounded-xl bg-base-200 p-2 shadow-lg">
      <fieldset disabled={!state || pending || !!state.pendingId}>
        <legend className="sr-only">Computers</legend>
        {!state && !resource.error && <p role="status">Loading computers…</p>}
        {state?.targets.map((target) => (
          <label
            key={target.id}
            className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 hover:bg-base-content/5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-primary"
          >
            <input
              type="radio"
              name="computer"
              value={target.id}
              checked={state.loadedId === target.id}
              onChange={() => connect(target.id)}
            />
            <span className="min-w-0 break-words">{target.name}</span>
          </label>
        ))}
      </fieldset>
      <Feedback error={error} />
      {resource.error && (
        <Action label="Retry workspace list" icon={RotateCw} onClick={resource.reload} />
      )}
    </div>
  );
}
