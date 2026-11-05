// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import type { DesktopBridge, WorkspaceState } from '../src/shared/desktop.js';
import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../src/ui/hooks/useFormDraft.js';

const initial = { name: '' };
const restore = (value: DraftValue) =>
  draftFields(value) && typeof value.name === 'string' && value.name.length <= 120
    ? { name: value.name }
    : null;
const draftKey = (resource = 'bot:new', workspace = 'web') =>
  `pi-form-draft:${JSON.stringify([location.origin, workspace, resource])}`;

function desktopWorkspace(state: () => Promise<WorkspaceState>): DesktopBridge {
  return {
    platform: 'linux',
    sandboxed: true,
    contextIsolated: true,
    workspaces: { state, connect: state },
    connections: {
      list: vi.fn(async () => ({ activeId: 'local', remotes: [] })),
      save: vi.fn(async () => ({ activeId: 'local', remotes: [] })),
      remove: vi.fn(async () => ({ activeId: 'local', remotes: [] })),
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('recovers a draft after remount and never writes the initial value', () => {
  const first = renderHook(() => useFormDraft('bot:new', initial, restore));
  expect(localStorage.length).toBe(0);
  act(() => first.result.current.setValue({ name: 'Travel planner' }));
  first.unmount();
  const second = renderHook(() => useFormDraft('bot:new', initial, restore));
  expect(second.result.current.value).toEqual({ name: 'Travel planner' });
  expect(second.result.current.recovered).toBe(true);
  expect(second.result.current.dirty).toBe(true);
});

it.each(['null', '{', '{"name":12}', '["unexpected"]', '{"name":"' + 'x'.repeat(121) + '"}'])(
  'ignores an invalid stored draft %s',
  (text) => {
    localStorage.setItem(draftKey(), text);
    const { result } = renderHook(() => useFormDraft('bot:new', initial, restore));
    expect(result.current.value).toEqual(initial);
    expect(result.current.recovered).toBe(false);
  },
);

it('restores only allow-listed fields from untrusted storage', () => {
  localStorage.setItem(
    draftKey(),
    JSON.stringify({ name: 'Travel planner', bot_token: 'untrusted' }),
  );
  const { result } = renderHook(() => useFormDraft('bot:new', initial, restore));
  expect(result.current.value).toEqual({ name: 'Travel planner' });
  act(() => result.current.setValue({ name: 'Trip planner' }));
  expect(localStorage.getItem(draftKey())).toBe('{"name":"Trip planner"}');
});

it('clears only the matching saved draft without resurrecting it on remount', () => {
  const first = renderHook(() => useFormDraft('bot:new', initial, restore));
  const saved = { name: 'Travel planner' };
  act(() => first.result.current.setValue(saved));
  act(() => first.result.current.clear(saved));
  expect(localStorage.getItem(draftKey())).toBeNull();
  expect(first.result.current.dirty).toBe(false);
  first.unmount();
  const second = renderHook(() => useFormDraft('bot:new', initial, restore));
  expect(second.result.current.value).toEqual(initial);
});

it.each([{ name: 'Newer edit' }, initial])(
  'keeps changes made while an older value was being saved: %j',
  (latest) => {
    const { result } = renderHook(() => useFormDraft('bot:new', initial, restore));
    const submitted = { name: 'Travel planner' };
    act(() => result.current.setValue(submitted));
    act(() => result.current.setValue(latest));
    act(() => result.current.clear(submitted));
    expect(JSON.parse(localStorage.getItem(draftKey())!)).toEqual(latest);
    expect(result.current.dirty).toBe(true);
  },
);

it('isolates resources and switches to the matching resource draft', () => {
  const { result, rerender } = renderHook(
    ({ resource }) => useFormDraft(resource, initial, restore),
    {
      initialProps: { resource: 'bot:1' },
    },
  );
  act(() => result.current.setValue({ name: 'First bot' }));
  rerender({ resource: 'bot:2' });
  expect(result.current.value).toEqual(initial);
  act(() => result.current.setValue({ name: 'Second bot' }));
  rerender({ resource: 'bot:1' });
  expect(result.current.value).toEqual({ name: 'First bot' });
});

it('clears a completed save for its original resource without changing another form', () => {
  const { result, rerender } = renderHook(
    ({ resource }) => useFormDraft(resource, initial, restore),
    {
      initialProps: { resource: 'bot:1' },
    },
  );
  const submitted = { name: 'First bot' };
  act(() => result.current.setValue(submitted));
  const finishFirstSave = result.current.clear;
  rerender({ resource: 'bot:2' });
  act(() => result.current.setValue({ name: 'Second bot' }));
  act(() => finishFirstSave(submitted));
  expect(localStorage.getItem(draftKey('bot:1'))).toBeNull();
  expect(result.current.value).toEqual({ name: 'Second bot' });
  expect(result.current.dirty).toBe(true);
});

it('keeps the form usable when browser storage is unavailable', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('Unavailable');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Unavailable');
  });
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new Error('Unavailable');
  });
  const { result } = renderHook(() => useFormDraft('bot:new', initial, restore));
  act(() => result.current.setValue({ name: 'Still editable' }));
  expect(result.current.value).toEqual({ name: 'Still editable' });
  expect(result.current.available).toBe(false);
  act(() => result.current.clear());
  expect(result.current.dirty).toBe(false);
});

it('warns on browser Back and keeps the current form when navigation is cancelled', () => {
  window.history.replaceState({ idx: 1 }, '');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const go = vi.spyOn(window.history, 'go').mockImplementation(() => {});
  const router = vi.fn();
  renderHook(() => useUnsavedFormWarning(true));
  window.addEventListener('popstate', router);
  window.history.replaceState({ idx: 0 }, '');
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(confirm).toHaveBeenCalledOnce();
  expect(go).toHaveBeenCalledWith(1);
  expect(router).not.toHaveBeenCalled();
  window.history.replaceState({ idx: 1 }, '');
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(confirm).toHaveBeenCalledOnce();
  expect(router).not.toHaveBeenCalled();
  window.removeEventListener('popstate', router);
});

it('reports ready only after the pending desktop scope has restored its exact draft', async () => {
  let resolveWorkspace!: (value: WorkspaceState) => void;
  const pending = new Promise<WorkspaceState>((resolve) => {
    resolveWorkspace = resolve;
  });
  vi.stubGlobal(
    'desktop',
    desktopWorkspace(() => pending),
  );
  const recovered = { name: 'Weekly review — Friday at 16:30' };
  localStorage.setItem(draftKey('bot:1', 'office'), JSON.stringify(recovered));
  const readyValues: Array<typeof initial> = [];
  const { result } = renderHook(() => {
    const draft = useFormDraft('bot:1', initial, restore);
    if (draft.ready) readyValues.push(draft.value);
    return draft;
  });
  expect(result.current.ready).toBe(false);
  expect(readyValues).toEqual([]);

  await act(async () => {
    resolveWorkspace({
      targets: [],
      loadedId: 'office',
      pendingId: null,
      local: false,
      error: null,
    });
  });

  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.value).toEqual(recovered);
  expect(result.current.recovered).toBe(true);
  expect(readyValues.length).toBeGreaterThan(0);
  expect(readyValues.every((value) => value.name === recovered.name)).toBe(true);
});

it.each(['error', 'no scope'])('keeps editing available with desktop %s', async (failure) => {
  vi.stubGlobal(
    'desktop',
    desktopWorkspace(async () => {
      if (failure === 'error') throw new Error('Workspace unavailable');
      return { targets: [], loadedId: null, pendingId: null, local: false, error: null };
    }),
  );
  const { result } = renderHook(() => useFormDraft('bot:1', initial, restore));
  await waitFor(() => expect(result.current.ready).toBe(true));
  act(() => result.current.setValue({ name: 'Still editable' }));
  expect(result.current.value).toEqual({ name: 'Still editable' });
  expect(result.current.available).toBe(false);
  expect(result.current.dirty).toBe(true);
  expect(localStorage.length).toBe(0);
});

it('isolates desktop workspaces before restoring a draft', async () => {
  let state: WorkspaceState = {
    targets: [],
    loadedId: 'office',
    pendingId: null,
    local: false,
    error: null,
  };
  const desktop = desktopWorkspace(vi.fn(async () => state));
  vi.stubGlobal('desktop', desktop);
  const office = renderHook(() => useFormDraft('bot:1', initial, restore));
  await waitFor(() => expect(office.result.current.ready).toBe(true));
  act(() => office.result.current.setValue({ name: 'Office bot' }));
  office.unmount();
  state = { ...state, loadedId: null, pendingId: 'home' };
  const home = renderHook(() => useFormDraft('bot:1', initial, restore));
  await waitFor(() => expect(home.result.current.ready).toBe(true));
  expect(home.result.current.value).toEqual(initial);
  expect(localStorage.getItem(draftKey('bot:1', 'office'))).toContain('Office bot');
  expect(localStorage.getItem(draftKey('bot:1', 'home'))).toBeNull();
});
