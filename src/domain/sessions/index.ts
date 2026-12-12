import { SessionsService } from './service.ts';
import { activeStatuses } from './state.ts';
import { submitWebPrompt } from './webPrompt.ts';
import { findVoicePrompt, submitVoicePrompt } from './voicePrompt.ts';
import { withAgentDeletion } from './deletion.ts';

import type { CreateSessionOptions, SessionFilters, SessionsDependencies } from './types.ts';

export type {
  JsonValue,
  JsonObject,
  ThinkingLevel,
  SessionStatus,
  Session,
  SessionRecord,
  SessionFilters,
  SessionPatch,
  AgentProfile,
  Model,
  ImageInput,
  TurnInput,
  ChannelContext,
  HostContext,
  ContentBlock,
  Message,
  ToolResult,
  DiscoverableCommand,
  RpcData,
  RpcResponse,
  RpcCommand,
  DialogRequest,
  DialogResponse,
  PartialEvent,
  PiEvent,
  TurnStatus,
  Turn,
  TurnPatch,
  ToolView,
  SessionView,
  TokenUsage,
  Snapshot,
  SessionUpdate,
  SessionNotification,
  SessionListener,
  PeerContext,
  SessionsRepository,
  TranscriptsPort,
  RuntimeStart,
  PiRuntime,
  PiPort,
  SessionsDependencies,
  CreateSessionOptions,
  RegisterSession,
} from './types.ts';

export {
  applyEvent,
  capEvent,
  capMessage,
  capText,
  hydrate,
  newView,
  partialText,
} from './state.ts';

export { imageModelError, validateTurn } from './turns.ts';
export { VoicePromptConflict } from './voicePrompt.ts';

export { addTokenUsage, tokenUsage } from './tokenUsage.ts';

/**
 * Create the session catalog, runtime, turn, and automation API.
 * @param dependencies - The persistence, transcript, runtime, clock, and observer adapters.
 * @returns The public session API.
 */
export function createSessions(dependencies: SessionsDependencies) {
  const service = new SessionsService(dependencies);

  return {
    ...catalogApi(service),
    ...runtimeApi(service),
    ...turnsApi(service),
    ...automationApi(service),
  };
}

function catalogApi(service: SessionsService) {
  return {
    /**
     * Find persisted session metadata.
     * @param id - The session ID.
     * @returns The session, or null when absent.
     */
    get: (id: string) => service.repo.get(id),

    /**
     * List sessions matching catalog filters.
     * @param filters - The optional owner, archive, search, and pagination filters.
     * @returns The matching sessions.
     */
    list: (filters?: SessionFilters) => service.repo.list(filters),

    /** List agents with unread answers across every conversation. */
    unreadAgentIds: () => service.repo.unreadAgentIds(),

    /** List agents whose live runtimes are starting or active. */
    workingAgentIds: () =>
      [...service.runtimes].flatMap(([id, runtime]) => {
        const agentId = service.repo.get(id)?.agent_id;

        return agentId && ['starting', ...activeStatuses].includes(runtime.view.status)
          ? [agentId]
          : [];
      }),

    /** Acknowledge only the supplied eligible answer IDs for this session. */
    markRead: service.markRead,

    /**
     * Resolve the agent standing session and optionally open it or submit a turn.
     * @param agentId - The owning agent ID.
     * @param options - The optional startup identity, start flag, and initial turn.
     * @returns The current session metadata.
     * @throws An error if the service or agent is unavailable or startup fails.
     */
    createForAgent: (agentId: number, options: CreateSessionOptions = {}) =>
      service.create(options, agentId),

    /**
     * Resolve a validated extension transcript already owned by a bot.
     * @param params - The transcript registration request.
     * @returns The existing owning session.
     * @throws An error if closed or the transcript is invalid or unowned.
     */
    register: service.register,

    /**
     * Validate and persist display metadata, then notify catalog listeners.
     * @param id - The session ID.
     * @param patch - The name, pin time, or archive time to change.
     * @returns The updated session.
     * @throws An error for an empty name or invalid timestamp; repository errors propagate.
     */
    updateMetadata: service.updateMetadata,

    /**
     * Validate and change a session name.
     * @param id - The session ID.
     * @param name - The nonblank replacement name.
     * @returns The updated session.
     * @throws An error for an empty name or missing session.
     */
    rename: (id: string, name: string) => service.updateMetadata(id, { name }),

    /**
     * Set or clear a session pin timestamp.
     * @param id - The session ID.
     * @param pinned - Whether to pin; defaults to true.
     * @returns The updated session.
     */
    pin: (id: string, pinned = true) =>
      service.updateMetadata(id, { pinned_at: pinned ? service.now() : null }),

    /**
     * Set or clear a session archive timestamp.
     * @param id - The session ID.
     * @param archived - Whether to archive; defaults to true.
     * @returns The updated session.
     */
    archive: (id: string, archived = true) =>
      service.updateMetadata(id, {
        archived_at: archived ? service.now() : null,
      }),

    /**
     * Subscribe to catalog changes.
     * @param listener - The callback invoked after metadata changes.
     * @returns A disposer that removes the listener.
     */
    subscribeCatalog: (listener: () => void) => {
      service.catalogListeners.add(listener);

      return () => {
        service.catalogListeners.delete(listener);
      };
    },
  };
}

function runtimeApi(service: SessionsService) {
  return {
    /**
     * Reuse or start one runtime per session, sharing concurrent startup.
     * @param id - The session ID.
     * @param options - The optional runtime identity.
     * @returns The opened session snapshot.
     * @throws An error when closed, stopping, invalid, unavailable, or unable to start safely.
     */
    open: service.open,

    /**
     * Stop the runtime, cancel unfinished work, and persist the stopped status.
     * @param id - The session ID.
     * @throws An error if missing, already stopping, or shutdown is not confirmed.
     */
    stop: service.stop,

    /** Stop the standing conversation and archive its transcript without changing its identity. */
    resetForAgent: service.resetForAgent,

    /** Stop owned runtimes and fence all new work through the deletion commit. */
    withAgentDeletion: (agentId: number, operation: () => Promise<void>) =>
      withAgentDeletion(service, agentId, operation),

    /**
     * Stop and delete a session after reference checks.
     * @param id - The session ID.
     * @throws An error for referenced work, concurrent stopping, or unconfirmed shutdown.
     */
    delete: service.deleteSession,

    /**
     * Open the runtime, validate a command, and apply its successful response.
     * @param id - The session ID.
     * @param cmd - The RPC command to execute.
     * @returns The runtime response, including explicit rejections.
     * @throws An error if opening, validation, or request delivery fails.
     */
    command: service.runtimeController.command,

    /**
     * Answer the current dialog and resume the admitted turn.
     * @param id - The session ID.
     * @param response - The extension interaction response.
     * @throws An error if the interaction is stale or response delivery fails.
     */
    respond: service.runtimeController.respond,

    /**
     * Clone live or persisted session state and include queued web prompts.
     * @param id - The session ID.
     * @returns The current view and notification sequence.
     * @throws An error if the offline session or transcript cannot be read.
     */
    snapshot: service.snapshot,

    /** Normalize a captured view with sequenced display hints. */
    displayView: service.streaming.view,

    /**
     * Subscribe to bounded, serialized session notifications.
     * @param id - The session ID.
     * @param listener - The callback that receives cloned notifications.
     * @returns A disposer that removes the subscription and queued updates.
     */
    subscribe: service.subscribe,

    /**
     * Read the active runtime generation, owner, and display status.
     * @param id - The session ID.
     * @returns The active peer context.
     * @throws An error if the runtime or session metadata is unavailable.
     */
    peerContext: service.runtimeController.peerContext,

    /**
     * Read runtime or discovery models and retain a missing current selection.
     * @param id - The optional session ID used for runtime discovery.
     * @param current - The optional current model to retain in the result.
     * @returns The available model catalog.
     * @throws An error if closed or model discovery fails.
     */
    availableModels: service.availableModels,

    /**
     * Start periodic queued-turn dispatch once while the service remains open.
     */
    start: service.startScanner,

    /**
     * Share service shutdown and permit another attempt after failed shutdown.
     * @throws An error if runtime shutdown cannot be confirmed.
     */
    close: service.close,
  };
}

function turnsApi(service: SessionsService) {
  return {
    /**
     * Persist a turn, notify consumers, and request session dispatch.
     * @param id - The session ID.
     * @param sourceKey - The durable deduplication key.
     * @param sourceKind - The source category.
     * @param input - The prompt and optional images.
     * @returns The queued or matching existing turn.
     * @throws An error if validation or durable admission fails.
     */
    submitTurn: service.submitTurn,

    /** Submit finalized speech to the existing chat queue with a stable receipt. */
    submitVoicePrompt: (id: string, utterance: string, message: string) =>
      submitVoicePrompt(service, id, utterance, message),

    findVoicePrompt: (id: string, utterance: string) => findVoicePrompt(service, id, utterance),

    /** Open the worker and accept an explicit chat message. */
    submitWebPrompt: (id: string, message: string, type: 'prompt' | 'follow_up' | 'steer') =>
      submitWebPrompt(service, id, message, type),

    /**
     * Find a durable turn record.
     * @param id - The turn ID.
     * @returns The turn, or null when absent.
     */
    getTurn: (id: string) => service.repo.getTurn(id),

    /**
     * List turns, optionally restricted to one session.
     * @param id - The optional session ID.
     * @returns The matching turns.
     */
    turns: (id?: string) => service.repo.turns(id),

    /**
     * Find a turn by its durable deduplication key.
     * @param key - The source key.
     * @returns The turn, or null when absent.
     */
    bySource: (key: string) => service.repo.bySource(key),

    /**
     * Wait for a durable turn to leave active waiting states.
     * @param id - The turn ID.
     * @param options - The optional abort signal; aborting does not cancel execution.
     * @returns The first terminal or uncertain turn state.
     * @throws An error if the turn is missing, the wait aborts, or the service closes.
     */
    waitTurn: service.waitTurn,

    /**
     * Cancel queued work or stop the runtime before cancelling admitted work.
     * @param id - The turn ID.
     * @returns The cancelled or already finished turn.
     * @throws An error if missing, stopping, or runtime shutdown is not confirmed.
     */
    cancelTurn: service.cancelTurn,

    /** Cancel an owned queued web turn; throws if absent, non-web, or no longer queued. */
    cancelQueuedTurn: service.cancelQueuedTurn,

    /**
     * Requeue only a turn explicitly rejected by the runtime.
     * @param id - The failed turn ID.
     * @returns The requeued turn.
     * @throws An error if missing or not an explicitly rejected failed turn.
     */
    retryTurn: service.retryTurn,

    /**
     * Request dispatch for sessions with queued turns while the service is open.
     */
    scan: service.scan,
  };
}

function automationApi(service: SessionsService) {
  return {
    /**
     * Execute a durable automation turn after checking agent ownership.
     * @param agentId - The expected owning agent ID.
     * @param sessionId - The automation session ID.
     * @param prompt - The automation prompt.
     * @param sourceKey - The optional deduplication key; defaults to a new automation UUID.
     * @returns The completed turn ID, session ID, and assistant result.
     * @throws An error for invalid ownership, unavailable agents, or noncompleted execution.
     */
    runAutomationResult: service.runAutomationResult,

    /**
     * Execute an automation prompt and wait for successful completion.
     * @param agentId - The expected owning agent ID.
     * @param sessionId - The automation session ID.
     * @param prompt - The automation prompt.
     * @param sourceKey - The optional durable deduplication key.
     * @throws An error for invalid ownership, unavailable agents, or noncompleted execution.
     */
    runAutomation: async (
      agentId: number,
      sessionId: string,
      prompt: string,
      sourceKey?: string,
    ): Promise<void> => {
      await service.runAutomationResult(agentId, sessionId, prompt, sourceKey);
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;
