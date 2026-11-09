import { useEffect, useRef, useState } from 'react';

import { useDesktopWorkspace } from '../components/workspaceSelector.tsx';

import { useDraftPersistence } from './useDraftPersistence.ts';

export type DraftValue =
  | string
  | number
  | boolean
  | null
  | Array<DraftValue>
  | { [key: string]: DraftValue };

export function draftFields(value: DraftValue): value is { [key: string]: DraftValue } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readDraft<T>(key: string, initial: T, restore: (value: DraftValue) => T | null) {
  try {
    const text = localStorage.getItem(key);
    const restored = text && text.length <= 1048576 ? restore(JSON.parse(text)) : null;
    return { value: restored ?? initial, recovered: restored !== null, available: true };
  } catch {
    return { value: initial, recovered: false, available: false };
  }
}

function clearSavedDraft<T>(key: string | null, savedValue: T, latestValue: T) {
  if (!key) return;
  const saved = JSON.stringify(savedValue);
  const latest = JSON.stringify(latestValue);
  if (latest !== saved) localStorage.setItem(key, latest);
  else if (localStorage.getItem(key) === saved) localStorage.removeItem(key);
}

/** Persist only explicitly selected non-secret fields. Call clear(savedValue) after a successful save. */
export function useFormDraft<T>(
  resource: string,
  initial: T,
  restore: (value: DraftValue) => T | null,
) {
  const workspace = useDesktopWorkspace();
  const scope = window.desktop
    ? workspace.value?.local
      ? 'local'
      : (workspace.value?.loadedId ?? workspace.value?.pendingId)
    : 'web';
  const key = scope ? `pi-form-draft:${JSON.stringify([location.origin, scope, resource])}` : null;
  const [state, setState] = useState(() => ({
    key,
    ...(key
      ? readDraft(key, initial, restore)
      : { value: initial, recovered: false, available: false }),
  }));
  const baseline = useRef(initial);
  const activeKey = useRef<string | null | undefined>(key);
  const current = useRef(state.value);
  const parser = useRef(restore);
  const { schedule, flush } = useDraftPersistence(key);
  parser.current = restore;

  useEffect(() => {
    activeKey.current = key;
    return () => {
      activeKey.current = undefined;
    };
  }, [key]);

  useEffect(() => {
    if (key === state.key) return;
    const next = key
      ? readDraft(key, initial, parser.current)
      : { value: initial, recovered: false, available: false };
    current.current = next.value;
    baseline.current = initial;
    setState({ key, ...next });
  }, [key, state.key, initial]);

  const setValue = (value: T) => {
    current.current = value;
    const original = baseline.current;
    schedule(
      key
        ? () => {
            let available = true;
            try {
              const text = JSON.stringify(value);
              if (text === JSON.stringify(original)) localStorage.removeItem(key);
              else localStorage.setItem(key, text);
            } catch {
              available = false;
            }
            setState((previous) => (previous.key === key ? { ...previous, available } : previous));
            return available;
          }
        : null,
    );
    setState((previous) => ({ ...previous, key, value }));
  };

  const clear = (savedValue: T = current.current) => {
    const active = activeKey.current === key;
    let available = active ? flush() : undefined;
    if (active) baseline.current = savedValue;
    try {
      clearSavedDraft(key, savedValue, active ? current.current : savedValue);
    } catch {
      available = false;
    }
    if (active)
      setState((previous) => ({
        ...previous,
        recovered: false,
        available: available ?? previous.available,
      }));
  };

  return {
    value: state.value,
    setValue,
    clear,
    recovered: state.recovered,
    available: state.available,
    ready:
      (!window.desktop || !!workspace.value || !!workspace.error) && (!key || state.key === key),
    dirty: JSON.stringify(state.value) !== JSON.stringify(baseline.current),
  };
}

function historyIndex(): number | null {
  const state = window.history.state as { idx?: number } | null;
  return typeof state?.idx === 'number' && Number.isSafeInteger(state.idx) ? state.idx : null;
}

/** Tokens stay in memory. Guard links, indexed browser history, and refresh/close while unsaved. */
export function useUnsavedFormWarning(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const navigate = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!link || link.getAttribute('target') === '_blank') return;
      if (window.confirm('Leave this form? Unsaved input will be lost.')) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const originalIndex = historyIndex();
    let restoring = false;
    const pop = (event: PopStateEvent) => {
      if (restoring) {
        restoring = false;
        event.stopImmediatePropagation();
        return;
      }
      const nextIndex = historyIndex();
      if (window.confirm('Leave this form? Unsaved input will be lost.')) return;
      if (originalIndex === null || nextIndex === null || originalIndex === nextIndex) return;
      event.stopImmediatePropagation();
      restoring = true;
      window.history.go(originalIndex - nextIndex);
    };
    window.addEventListener('popstate', pop, true);
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', navigate, true);
    return () => {
      window.removeEventListener('popstate', pop, true);
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', navigate, true);
    };
  }, [active]);
}
