import { randomBytes } from 'node:crypto';
import { activeStatuses } from './state.js';
import type { AgentProfile, CreateSessionOptions, RegisterSession, Session, SessionsDependencies } from './types.js';

function metadataDate(value: string | null): string | null {
  if (value === null) return null;
  const time = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(time)) throw new Error('Invalid metadata timestamp');
  return new Date(time).toISOString();
}

export class SessionCatalog {
  readonly listeners = new Set<() => void>();

  constructor(private readonly dependencies: SessionsDependencies) {}

  now = () => (this.dependencies.now?.() ?? new Date()).toISOString();

  changed = () => {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        if (error instanceof Error) this.dependencies.onError?.(error);
      }
    }
  };

  required = (id: string): Session => {
    const record = this.dependencies.repository.get(id);
    if (!record) throw new Error('Session not found');
    return record;
  };

  profileFor = (session: Session): AgentProfile | null => {
    if (session.agent_id === null) return null;
    const profile = this.dependencies.getAgent(session.agent_id);
    if (!profile || profile.archived_at !== null) throw new Error('Agent is archived or missing');
    return profile;
  };

  makeSession = (options: CreateSessionOptions, agentId: number | null): Session => {
    const id = options.id ?? this.dependencies.newId?.() ?? randomBytes(9).toString('base64url');
    if (!/^[A-Za-z0-9_-]{12}$/.test(id)) throw new Error('Invalid session metadata');
    const timestamp = this.now();
    return {
      id,
      name: options.name?.trim() || 'New session',
      agent_id: agentId,
      source: options.source ?? 'general',
      status: options.start === false ? 'idle' : 'starting',
      session_file: null,
      pi_session_id: null,
      pinned_at: null,
      archived_at: null,
      last_activity_at: null,
      created_at: timestamp,
      updated_at: timestamp,
    };
  };

  register = (params: RegisterSession): Session => {
    if (!params.session_file) throw new Error('Session file not found');
    const file = this.dependencies.transcripts.validate(params.session_file, 'extension');
    const metadata = this.makeSession({ name: params.name, source: 'extension', start: false }, null);
    const record = this.dependencies.repository.register({
      ...metadata,
      session_file: file,
      pi_session_id: params.pi_session_id ?? null,
      status: 'stopped',
    });
    this.changed();
    return record;
  };

  status(id: string, status: Session['status']): void {
    const previous = this.dependencies.repository.get(id);
    if (!previous) return;
    const completed =
      activeStatuses.includes(previous.status) && ['settled', 'idle', 'completed', 'failed', 'error'].includes(status);
    this.dependencies.repository.update(id, { status, ...(completed ? { last_activity_at: this.now() } : {}) });
    this.changed();
  }

  promptActivity = (id: string, message: string): void => {
    const metadata = this.required(id);
    const derived = message.trim().split(/\s+/u).slice(0, 6).join(' ');
    this.dependencies.repository.update(id, {
      last_activity_at: this.now(),
      ...(metadata.source === 'general' && metadata.name === 'New session' && derived ? { name: derived } : {}),
    });
    this.changed();
  };

  updateMetadata = (
    id: string,
    patch: { name?: string; pinned_at?: string | null; archived_at?: string | null },
  ): Session => {
    const clean: { name?: string; pinned_at?: string | null; archived_at?: string | null } = {};
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw new Error('Name is required');
      clean.name = patch.name.trim();
    }
    if (patch.pinned_at !== undefined) clean.pinned_at = metadataDate(patch.pinned_at);
    if (patch.archived_at !== undefined) clean.archived_at = metadataDate(patch.archived_at);
    const record = this.dependencies.repository.update(id, clean);
    this.changed();
    return record;
  };
}
