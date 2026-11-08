// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import type { DesktopBridge, WorkspaceState } from '../src/shared/desktop.ts';
import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../src/ui/hooks/useFormDraft.ts';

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
  vi.useRealTimers();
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
  vi.useFakeTimers();
  localStorage.setItem(
    draftKey(),
    JSON.stringify({ name: 'Travel planner', bot_token: 'untrusted' }),
  );
  const { result } = renderHook(() => useFormDraft('bot:new', initial, restore));
  expect(result.current.value).toEqual({ name: 'Travel planner' });
  act(() => result.current.setValue({ name: 'Trip planner' }));
  act(() => vi.advanceTimersByTime(250));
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

describe('debounced form persistence', () => {
  beforeEach(() => vi.useFakeTimers());

  it('updates state immediately and writes only the latest edit after 250 ms idle', () => {
    const write = vi.spyOn(Storage.prototype, 'setItem');
    const remove = vi.spyOn(Storage.prototype, 'removeItem');
    const { result } = renderHook(() => useFormDraft('bot:new', initial, restore));
    for (const name of ['T', 'Tr', 'Trip']) {
      act(() => result.current.setValue({ name }));
      expect(result.current.value).toEqual({ name });
      expect(result.current.dirty).toBe(true);
      act(() => vi.advanceTimersByTime(200));
      expect(write).not.toHaveBeenCalled();
    }
    act(() => vi.advanceTimersByTime(49));
    expect(write).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(write).toHaveBeenCalledExactlyOnceWith(draftKey(), '{"name":"Trip"}');
    expect(remove).not.toHaveBeenCalled();
  });

  it.each(['pagehide', 'hidden', 'unmount'])('flushes on %s and cancels the timer', (event) => {
    const write = vi.spyOn(Storage.prototype, 'setItem');
    const hook = renderHook(() => useFormDraft('bot:new', initial, restore));
    act(() => hook.result.current.setValue({ name: 'Latest edit' }));
    expect(write).not.toHaveBeenCalled();
    act(() => {
      if (event === 'unmount') hook.unmount();
      else if (event === 'hidden') {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      } else window.dispatchEvent(new Event('pagehide'));
    });
    expect(localStorage.getItem(draftKey())).toBe('{"name":"Latest edit"}');
    act(() => vi.runAllTimers());
    expect(write).toHaveBeenCalledOnce();
  });

  it('flushes the old resource before restoring the next resource', () => {
    const { result, rerender } = renderHook(
      ({ resource }) => useFormDraft(resource, initial, restore),
      { initialProps: { resource: 'bot:1' } },
    );
    act(() => result.current.setValue({ name: 'First' }));
    expect(localStorage.length).toBe(0);
    rerender({ resource: 'bot:2' });
    expect(localStorage.getItem(draftKey('bot:1'))).toBe('{"name":"First"}');
    expect(result.current.value).toEqual(initial);
    act(() => result.current.setValue({ name: 'Second' }));
    act(() => vi.runAllTimers());
    expect(localStorage.getItem(draftKey('bot:2'))).toBe('{"name":"Second"}');
    expect(localStorage.getItem(draftKey('bot:1'))).toBe('{"name":"First"}');
  });
});

describe('form save completion', () => {
  beforeEach(() => vi.useFakeTimers());

  it('does not resurrect an older persisted draft after clearing a pending edit', () => {
    localStorage.setItem(draftKey(), '{"name":"Recovered"}');
    const hook = renderHook(() => useFormDraft('bot:new', initial, restore));
    const saved = { name: 'Saved' };
    act(() => hook.result.current.setValue(saved));
    act(() => hook.result.current.clear(saved));
    expect(hook.result.current.dirty).toBe(false);
    expect(hook.result.current.recovered).toBe(false);
    act(() => vi.runAllTimers());
    hook.unmount();
    expect(localStorage.getItem(draftKey())).toBeNull();
    const next = renderHook(() => useFormDraft('bot:new', initial, restore));
    expect(next.result.current.value).toEqual(initial);
  });

  it.each([0, 250])('preserves edits made during a pending save after %i ms', async (delay) => {
    const { result } = renderHook(() => useFormDraft('bot:new', initial, restore));
    const submitted = { name: 'Submitted' };
    act(() => result.current.setValue(submitted));
    const clear = result.current.clear;
    let finish!: () => void;
    const saving = new Promise<void>((resolve) => {
      finish = resolve;
    }).then(() => clear(submitted));
    act(() => result.current.setValue({ name: 'Newer' }));
    act(() => vi.advanceTimersByTime(delay));
    await act(async () => {
      finish();
      await saving;
    });
    expect(result.current.value).toEqual({ name: 'Newer' });
    expect(result.current.dirty).toBe(true);
    act(() => vi.runAllTimers());
    expect(localStorage.getItem(draftKey())).toBe('{"name":"Newer"}');
    act(() => result.current.setValue(submitted));
    act(() => vi.runAllTimers());
    expect(result.current.dirty).toBe(false);
    expect(localStorage.getItem(draftKey())).toBeNull();
  });

  it.each(['Submitted', 'Newer first'])(
    'keeps another resource pending edit after an old clear with old draft %s',
    (name) => {
      const { result, rerender } = renderHook(
        ({ resource }) => useFormDraft(resource, initial, restore),
        { initialProps: { resource: 'bot:1' } },
      );
      const submitted = { name: 'Submitted' };
      act(() => result.current.setValue(submitted));
      const finish = result.current.clear;
      act(() => result.current.setValue({ name }));
      rerender({ resource: 'bot:2' });
      act(() => result.current.setValue({ name: 'Second' }));
      act(() => finish(submitted));
      expect(result.current.value).toEqual({ name: 'Second' });
      expect(result.current.dirty).toBe(true);
      act(() => vi.runAllTimers());
      expect(localStorage.getItem(draftKey('bot:1'))).toBe(
        name === submitted.name ? null : JSON.stringify({ name }),
      );
      expect(localStorage.getItem(draftKey('bot:2'))).toBe('{"name":"Second"}');
    },
  );
});

describe('form persistence failures', () => {
  beforeEach(() => vi.useFakeTimers());

  it('reports write failures without losing edits and recovers on the next write', () => {
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('Quota exceeded');
    });
    const { result } = renderHook(() => useFormDraft('bot:new', initial, restore));
    act(() => result.current.setValue({ name: 'Retained' }));
    act(() => vi.runAllTimers());
    expect(result.current.available).toBe(false);
    expect(result.current.value).toEqual({ name: 'Retained' });
    expect(result.current.dirty).toBe(true);
    act(() => result.current.setValue({ name: 'Retry' }));
    act(() => vi.runAllTimers());
    expect(write).toHaveBeenCalledTimes(2);
    expect(result.current.available).toBe(true);
    expect(localStorage.getItem(draftKey())).toBe('{"name":"Retry"}');
  });

  it('does not hide a later storage failure when an older save callback clears the form', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Unavailable');
    });
    const { result } = renderHook(() => useFormDraft('bot:new', initial, restore));
    const saved = { name: 'Submitted' };
    act(() => result.current.setValue(saved));
    const finish = result.current.clear;
    act(() => vi.runAllTimers());
    expect(result.current.available).toBe(false);
    act(() => finish(saved));
    expect(result.current.available).toBe(false);
    expect(result.current.dirty).toBe(false);
  });

  it('contains removal failures during lifecycle flush and keeps the latest state', () => {
    localStorage.setItem(draftKey(), '{"name":"Recovered"}');
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('Unavailable');
    });
    const { result } = renderHook(() => useFormDraft('bot:new', initial, restore));
    act(() => result.current.setValue(initial));
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(result.current.value).toEqual(initial);
    expect(result.current.available).toBe(false);
    expect(result.current.dirty).toBe(false);
    act(() => vi.runAllTimers());
    expect(Storage.prototype.removeItem).toHaveBeenCalledOnce();
  });

  it('contains flush and clear failures and never retries a cleared pending value', () => {
    const { result, unmount } = renderHook(() => useFormDraft('bot:new', initial, restore));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Unavailable');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Unavailable');
    });
    act(() => result.current.setValue({ name: 'Saved' }));
    act(() => result.current.clear());
    expect(result.current.available).toBe(false);
    expect(result.current.dirty).toBe(false);
    const write = vi.mocked(Storage.prototype.setItem);
    const calls = write.mock.calls.length;
    act(() => vi.runAllTimers());
    unmount();
    expect(write).toHaveBeenCalledTimes(calls);
  });
});

describe('form save completion after unmount', () => {
  beforeEach(() => vi.useFakeTimers());

  it.each([0, 250])('preserves a newer remounted draft after %i ms idle', (delay) => {
    const first = renderHook(() => useFormDraft('bot:new', initial, restore));
    const submitted = { name: 'Submitted' };
    act(() => first.result.current.setValue(submitted));
    const finish = first.result.current.clear;
    act(() => first.result.current.setValue({ name: 'Obsolete edit' }));
    first.unmount();

    const second = renderHook(() => useFormDraft('bot:new', initial, restore));
    act(() => second.result.current.setValue({ name: 'New mounted edit' }));
    act(() => vi.advanceTimersByTime(delay));
    const write = vi.spyOn(Storage.prototype, 'setItem');
    act(() => finish(submitted));
    expect(write).not.toHaveBeenCalled();
    expect(second.result.current.value).toEqual({ name: 'New mounted edit' });
    expect(second.result.current.dirty).toBe(true);
    act(() => vi.runAllTimers());
    second.unmount();

    const third = renderHook(() => useFormDraft('bot:new', initial, restore));
    expect(third.result.current.value).toEqual({ name: 'New mounted edit' });
  });

  it.each(['Submitted', 'Newer edit'])(
    'only removes a matching saved draft after unmount: %s',
    (name) => {
      const hook = renderHook(() => useFormDraft('bot:new', initial, restore));
      const submitted = { name: 'Submitted' };
      act(() => hook.result.current.setValue(submitted));
      const finish = hook.result.current.clear;
      act(() => hook.result.current.setValue({ name }));
      hook.unmount();
      act(() => finish(submitted));
      expect(localStorage.getItem(draftKey())).toBe(
        name === submitted.name ? null : JSON.stringify({ name }),
      );
    },
  );

  it('keeps save completion active after StrictMode effect replay', () => {
    const hook = renderHook(() => useFormDraft('bot:new', initial, restore), {
      reactStrictMode: true,
    });
    const submitted = { name: 'Submitted' };
    act(() => hook.result.current.setValue(submitted));
    const finish = hook.result.current.clear;
    act(() => hook.result.current.setValue(initial));
    act(() => finish(submitted));
    expect(hook.result.current.dirty).toBe(true);
    expect(localStorage.getItem(draftKey())).toBe(JSON.stringify(initial));
  });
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
  const submitted = { name: 'Submitted office bot' };
  act(() => office.result.current.setValue(submitted));
  const finish = office.result.current.clear;
  act(() => office.result.current.setValue({ name: 'Office bot' }));
  office.unmount();
  state = { ...state, loadedId: null, pendingId: 'home' };
  const home = renderHook(() => useFormDraft('bot:1', initial, restore));
  await waitFor(() => expect(home.result.current.ready).toBe(true));
  expect(home.result.current.value).toEqual(initial);
  act(() => home.result.current.setValue({ name: 'Home bot' }));
  act(() => finish(submitted));
  home.unmount();
  expect(localStorage.getItem(draftKey('bot:1', 'office'))).toBe('{"name":"Office bot"}');
  expect(localStorage.getItem(draftKey('bot:1', 'home'))).toBe('{"name":"Home bot"}');
});
