import type { RefObject } from 'react';

import { eventsUrl } from '../api.ts';
import type { SessionReadRequest, Snapshot, SnapshotEvent } from '../apiTypes.ts';
import { applySessionChange } from '../../shared/sessionProtocol.ts';
import { parseSessionEvent } from '../../shared/sessionValidation.ts';
import { prependHistory } from './sessionHistory.ts';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting';

type Change = Extract<SnapshotEvent, { type: 'change' }>;

interface SessionSetters {
  reportError: (message: string) => void;
  setSnapshot: (snapshot: Snapshot | null) => void;
  setError: (error: string) => void;
  setConnection: (connection: ConnectionState) => void;
  setLoadingOlder: (loading: boolean) => void;
  setHistoryError: (error: string) => void;
}

function pendingRead() {
  let finish = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });

  return { done, finish };
}

class SessionReader {
  snapshot: Snapshot | null = null;
  minimumSequence = -1;
  requiredSequence = -1;
  refreshing: ReturnType<typeof pendingRead> | null = null;
  blocked = false;
  requestId = 0;
  pending: (ReturnType<typeof pendingRead> & { id: number }) | null = null;
  timeout: ReturnType<typeof setTimeout> | undefined;
  refreshTimeout: ReturnType<typeof setTimeout> | undefined;

  get waiting() {
    return this.refreshing !== null;
  }

  constructor(
    readonly setters: SessionSetters,
    readonly send: (request: SessionReadRequest) => boolean,
  ) {}

  cancelHistory() {
    this.pending?.finish();
    this.pending = null;
    clearTimeout(this.timeout);
    this.setters.setLoadingOlder(false);
  }

  finishRefresh() {
    this.refreshing?.finish();
    this.refreshing = null;
    clearTimeout(this.refreshTimeout);
  }

  cancelReads() {
    this.finishRefresh();
    this.cancelHistory();
  }

  refresh = () => {
    if (this.refreshing) return this.refreshing.done;

    const pending = pendingRead();
    this.refreshing = pending;
    this.cancelHistory();
    this.blocked = false;
    this.setters.setError('');
    this.refreshTimeout = setTimeout(() => {
      this.finishRefresh();
      this.setters.setError('Conversation request timed out. Try again.');
    }, 10000);
    if (!this.send({ type: 'snapshot' })) {
      this.finishRefresh();
      this.setters.setError('The connection is not ready. Try again.');
    }

    return pending.done;
  };

  older = () => {
    if (this.pending) return this.pending.done;

    const before = this.snapshot?.history?.start;

    if (!before || this.waiting || this.blocked) return Promise.resolve();

    const id = ++this.requestId;
    const pending = pendingRead();
    this.pending = { id, ...pending };

    this.setters.setLoadingOlder(true);
    this.setters.setHistoryError('');
    if (!this.send({ type: 'history', request_id: id, before, limit: 50 })) {
      this.cancelHistory();
      this.setters.setHistoryError('The connection is not ready. Try again.');
      return pending.done;
    }

    this.timeout = setTimeout(() => {
      this.cancelHistory();
      this.setters.setHistoryError('History request timed out. Try again.');
    }, 10000);
    return pending.done;
  };

  install(snapshot: Snapshot) {
    this.snapshot = snapshot;
    this.setters.setSnapshot(snapshot);
    this.setters.setError('');
  }

  history(event: Extract<SnapshotEvent, { type: 'history' | 'error' }>) {
    if (event.request_id !== this.pending?.id || !this.pending) return;

    this.cancelHistory();
    if (event.type === 'error') {
      this.setters.setHistoryError(event.error);
      return;
    }

    const merged = this.snapshot && prependHistory(this.snapshot, event, this.minimumSequence);

    if (merged) this.install(merged);
    else
      this.setters.setHistoryError('The conversation changed. Try loading older messages again.');
  }

  reportViewError(fields: Change['change']['fields'], previous?: Snapshot['view']) {
    if (fields?.error && fields.error !== previous?.error) this.setters.reportError(fields.error);
    else if (fields?.commands_error && fields.commands_error !== previous?.commands_error)
      this.setters.reportError(fields.commands_error);
  }

  change(event: Change) {
    if (this.blocked || event.sequence <= (this.snapshot?.sequence ?? -1)) return;

    if (this.waiting || !this.snapshot || event.sequence !== this.snapshot.sequence + 1) {
      this.requiredSequence = Math.max(this.requiredSequence, event.sequence);
      void this.refresh();
      return;
    }

    // shortcut: partial-only changes permit stale pages; broaden with a history revision.
    if (Object.keys(event.change).some((key) => key !== 'partial'))
      this.minimumSequence = event.sequence;
    this.install(applySessionChange(this.snapshot, event));
    this.reportViewError(event.change.fields);
  }

  acceptSnapshot(event: Extract<SnapshotEvent, { type: 'snapshot' }>) {
    if (event.sequence < (this.snapshot?.sequence ?? -1)) {
      if (!this.waiting) return;

      this.finishRefresh();
      this.setters.setError('The conversation snapshot is out of date. Try again.');
      return;
    }

    this.blocked = false;
    this.cancelHistory();
    this.minimumSequence = event.sequence;
    if (event.sequence < this.requiredSequence) {
      if (!this.waiting) void this.refresh();
      else if (!this.send({ type: 'snapshot' })) this.finishRefresh();
      return;
    }

    this.reportViewError(event.view, this.snapshot?.view);
    this.install(event.sequence === this.snapshot?.sequence ? this.snapshot : event);
    this.setters.setConnection('live');
    this.finishRefresh();
  }

  dispatch(event: SnapshotEvent) {
    if (event.type === 'history') this.history(event);
    else if (event.type === 'error') {
      if (event.request_id !== undefined) return this.history(event);

      this.cancelReads();
      this.blocked = true;
      this.setters.setError(event.error);
    } else if (event.type === 'snapshot') this.acceptSnapshot(event);
    else if (event.type === 'change') this.change(event);
    else if (event.sequence > (this.snapshot?.sequence ?? -1)) {
      this.requiredSequence = Math.max(this.requiredSequence, event.sequence);
      void this.refresh();
    }
  }

  receive(text: string, id: string) {
    try {
      const event = parseSessionEvent(text, id);

      if (event) this.dispatch(event);
    } catch {
      this.cancelHistory();
      void this.refresh();
      this.setters.setError('Could not read a live update. Reloading the conversation.');
    }
  }
}

/** Each connection owns its baseline and pending reads; old sockets cannot install state. */
export function subscribeSession(
  id: string,
  setters: SessionSetters,
  reload: RefObject<() => Promise<void>>,
  older: RefObject<() => Promise<void>>,
) {
  let disposed = false;
  let socket: WebSocket | null = null;
  let reader: SessionReader | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;

  setters.setSnapshot(null);
  setters.setError('');
  setters.setHistoryError('');
  setters.setLoadingOlder(false);
  setters.setConnection('connecting');

  const connect = () => {
    if (disposed) return;

    const current = new WebSocket(eventsUrl(id));
    const updates = new SessionReader(setters, (request) => {
      if (disposed || socket !== current || current.readyState !== 1) return false;

      try {
        current.send(JSON.stringify(request));
        return true;
      } catch {
        return false;
      }
    });

    reader = updates;
    socket = current;
    reload.current = updates.refresh;
    older.current = updates.older;
    current.onopen = () => {
      if (disposed || socket !== current) return;
      delay = 1000;
    };
    current.onmessage = (message: MessageEvent<string>) => {
      if (!disposed && socket === current) updates.receive(message.data, id);
    };
    current.onclose = () => {
      if (disposed || socket !== current) return;

      socket = null;
      updates.cancelReads();
      setters.setConnection('reconnecting');
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 10000);
    };
    current.onerror = () => current.close();
  };

  connect();

  return () => {
    disposed = true;
    reader?.cancelReads();
    clearTimeout(timer);
    socket?.close();
    reload.current = async () => {};
    older.current = async () => {};
  };
}
