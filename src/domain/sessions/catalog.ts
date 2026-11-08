import { activeStatuses } from './state.ts';

import type { AgentProfile, RegisterSession, Session, SessionsDependencies } from './types.ts';

function metadataDate(value: string | null): string | null {
  if (value === null) return null;

  const time = Date.parse(value);

  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(time))
    throw new Error('Invalid metadata timestamp');

  return new Date(time).toISOString();
}

export class SessionCatalog {
  readonly listeners = new Set<() => void>();

  /**
   * Bind session metadata, agent, transcript, and notification dependencies.
   * @param dependencies - The session adapters and callbacks.
   */
  constructor(private readonly dependencies: SessionsDependencies) {}

  /**
   * Read the injected clock as an ISO timestamp.
   * @returns The current ISO timestamp.
   */
  now = () => (this.dependencies.now?.() ?? new Date()).toISOString();

  /**
   * Notify catalog listeners and report listener errors.
   */
  changed = () => {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        if (error instanceof Error) this.dependencies.onError?.(error);
      }
    }
  };

  /**
   * Require persisted session metadata.
   * @param id - The session ID.
   * @returns The stored session.
   * @throws An error if the session does not exist.
   */
  required = (id: string): Session => {
    const record = this.dependencies.repository.get(id);

    if (!record) throw new Error('Session not found');

    return record;
  };

  /**
   * Require the session to belong to an active agent.
   * @param session - The persisted session metadata.
   * @returns The active owning agent profile.
   * @throws An error if the agent is missing or archived.
   */
  profileFor = (session: Session): AgentProfile | null => {
    const profile = this.dependencies.getAgent(session.agent_id);

    if (!profile || profile.archived_at !== null) throw new Error('Agent is archived or missing');

    return profile;
  };

  /**
   * Resolve an extension transcript that already belongs to a bot.
   * @param params - The transcript registration request.
   * @returns The existing owning session.
   * @throws An error for an absent, invalid, or unowned transcript.
   */
  register = (params: RegisterSession): Session => {
    if (!params.session_file) throw new Error('Session file not found');

    const file = this.dependencies.transcripts.validate(params.session_file, 'extension');
    const record = this.dependencies.repository.byTranscript(file);

    if (!record) throw new Error('Session transcript must already belong to a bot');

    return record;
  };

  /**
   * Persist a known session status and record completed activity transitions.
   * @param id - The session ID.
   * @param status - The runtime status to persist.
   */
  status(id: string, status: Session['status']): void {
    const previous = this.dependencies.repository.get(id);

    if (!previous || previous.status === status) return;

    const completed =
      activeStatuses.includes(previous.status) &&
      ['settled', 'idle', 'completed', 'failed', 'error'].includes(status);

    this.dependencies.repository.update(id, {
      status,
      ...(completed ? { last_activity_at: this.now() } : {}),
    });
    this.changed();
  }

  /**
   * Record prompt activity and derive a name for unnamed general sessions.
   * @param id - The session ID.
   * @param message - The prompt used to derive a short name.
   * @throws An error if the session does not exist.
   */
  promptActivity = (id: string, message: string): void => {
    const metadata = this.required(id);
    const derived = message.trim().split(/\s+/u).slice(0, 6).join(' ');

    this.dependencies.repository.update(id, {
      last_activity_at: this.now(),
      ...(metadata.source === 'general' && metadata.name === 'New session' && derived
        ? { name: derived }
        : {}),
    });
    this.changed();
  };

  /**
   * Validate and persist display metadata, then notify catalog listeners.
   * @param id - The session ID.
   * @param patch - The name, pin time, or archive time to change.
   * @returns The updated session.
   * @throws An error for an empty name or invalid timestamp; repository errors propagate.
   */
  updateMetadata = (
    id: string,
    patch: {
      name?: string;
      pinned_at?: string | null;
      archived_at?: string | null;
    },
  ): Session => {
    const clean: {
      name?: string;
      pinned_at?: string | null;
      archived_at?: string | null;
    } = {};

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
