import { useCallback, useEffect, useRef, useState } from 'react';

/** Poll sequentially; ignore stale requests after refresh, mutation, or unmount. */
export function useGroupPoll<T>(loader: (signal: AbortSignal) => Promise<T>) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);

  const reload = useCallback(() => {
    generation.current += 1;
    setRevision((current) => current + 1);
  }, []);

  const update = (change: (current: T | null) => T | null) => {
    reload();
    setValue(change);
  };

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const isCurrent = (current: number) =>
      !controller.signal.aborted && current === generation.current;

    const load = async () => {
      const current = generation.current;

      try {
        const result = await loader(controller.signal);

        if (!isCurrent(current)) return;

        setValue(result);
        setError('');
      } catch (reason) {
        if (isCurrent(current)) {
          setError(reason instanceof Error ? reason.message : 'Could not load groups.');
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 2000);
      }
    };
    void load();

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [loader, revision]);

  return { value, error, reload, update };
}
