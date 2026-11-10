import type { SessionView } from '../apiTypes.ts';
import { parseSessionEvent } from '../../shared/sessionValidation.ts';

const databaseName = 'pi-session-cache-v1';
const storeName = 'transcripts';

function openCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let blocked = false;
    const timeout = setTimeout(() => {
      blocked = true;
      reject(new Error('Session cache open timed out'));
    }, 1000);

    request.onupgradeneeded = () => {
      request.result
        .createObjectStore(storeName, { keyPath: 'id' })
        .createIndex('savedAt', 'savedAt');
    };
    request.onsuccess = () => {
      clearTimeout(timeout);
      if (blocked) {
        request.result.close();

        return;
      }

      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => {
      clearTimeout(timeout);
      reject(request.error);
    };
    request.onblocked = () => {
      clearTimeout(timeout);
      blocked = true;
      reject(new Error('Session cache is blocked'));
    };
  });
}

/** Read display-only history. Live state always comes from the server. */
export async function readSessionCache(id: string): Promise<SessionView | null> {
  let database: IDBDatabase | undefined;

  try {
    database = await openCache();
    const transaction = database.transaction(storeName, 'readonly');
    const request = transaction.objectStore(storeName).get(id);
    const text = await new Promise<string | undefined>((resolve, reject) => {
      request.onsuccess = () => resolve((request.result as { text: string } | undefined)?.text);
      request.onerror = () => reject(request.error);
    });
    if (!text) return null;

    const event = parseSessionEvent(text, id);

    return event?.type === 'snapshot' ? event.view : null;
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

interface Observation {
  observedAt: number;
  observationOrder: number;
  observationSource: string;
}

const observationSource = `${performance.timeOrigin}:${Math.random()}`;
let observationOrder = 0;

function observationTime(): Observation {
  // shortcut: cross-tab clock ties and changed clocks cannot prove freshness; use server revisions if needed.
  return {
    observedAt: performance.timeOrigin + performance.now(),
    observationOrder: ++observationOrder,
    observationSource,
  };
}

function transcriptText(id: string, view: SessionView): string {
  return JSON.stringify({
    type: 'snapshot',
    session_id: id,
    sequence: 0,
    view: {
      status: 'stopped',
      messages: view.messages,
      tools: view.tools,
      tool_order: view.tool_order,
    },
  });
}

/** Save the first transcript immediately, then coalesce changes in fixed 500 ms windows. */
export function createSessionCacheWriter(id: string) {
  let latest: { view: SessionView; observation: Observation } | null = null;
  let previous: SessionView | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const pending = latest;
    latest = null;
    if (!pending) return;

    void writeSessionCache(id, pending.view, pending.observation).then((saved) => {
      if (saved === false && previous === pending.view) previous = null;
    });
  };

  return {
    schedule(view: SessionView) {
      if (
        previous?.messages === view.messages &&
        previous.tools === view.tools &&
        previous.tool_order === view.tool_order
      )
        return;

      previous = view;
      latest = { view, observation: observationTime() };
      if (timer !== undefined) return;

      flush();
      timer = setTimeout(flush, 500);
    },
    flush,
  };
}

/** Persist the five most recently saved transcripts for later visits. */
export async function writeSessionCache(
  id: string,
  view: SessionView,
  observation = observationTime(),
): Promise<boolean | 'oversized'> {
  let database: IDBDatabase | undefined;

  try {
    const text = transcriptText(id, view);
    // shortcut: skip transcripts above 16 MiB; add paged caching if larger histories need it.
    if (new TextEncoder().encode(text).length > 16 * 1024 * 1024) return 'oversized';

    database = await openCache();
    const transaction = database.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    const existing = store.get(id);
    existing.onsuccess = () => {
      const row = existing.result as Partial<Observation> | undefined;
      if (row?.observedAt !== undefined) {
        if (row.observedAt > observation.observedAt) return;
        if (
          row.observedAt === observation.observedAt &&
          (row.observationSource !== observation.observationSource ||
            (row.observationOrder ?? 0) >= observation.observationOrder)
        )
          return;
      }

      const newest = store.index('savedAt').openKeyCursor(null, 'prev');
      newest.onsuccess = () => {
        const savedAt = Number(newest.result?.key ?? 0) + 1;
        store.put({ id, text, savedAt, ...observation });
        const cursor = store.index('savedAt').openKeyCursor(null, 'prev');
        let count = 0;

        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (!entry) return;
          if (++count > 5) store.delete(entry.primaryKey);
          entry.continue();
        };
      };
    };
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });

    return true;
  } catch {
    // Caching is optional when browser storage is unavailable or full.
    return false;
  } finally {
    database?.close();
  }
}
