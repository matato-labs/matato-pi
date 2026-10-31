import { SessionsService } from './service.js';
import type { CreateSessionOptions, SessionFilters, SessionsDependencies } from './types.js';
export type {
  JsonValue,
  JsonObject,
  ThinkingLevel,
  SessionStatus,
  Session,
  SessionFilters,
  SessionPatch,
  AgentProfile,
  Model,
  ImageInput,
  TurnInput,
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
} from './types.js';
export {
  applyEvent,
  capEvent,
  capMessage,
  capText,
  hydrate,
  newView,
  partialText,
} from './state.js';
export { validateTurn } from './turns.js';

export function createSessions(dependencies: SessionsDependencies) {
  const service = new SessionsService(dependencies);
  return {
    get: (id: string) => service.repo.get(id),
    list: (filters?: SessionFilters) => service.repo.list(filters),
    createForAgent: (agentId: number, options: CreateSessionOptions = {}) =>
      service.create(options, agentId),
    register: service.register,
    open: service.open,
    stop: service.stop,
    delete: service.deleteSession,
    command: service.command,
    respond: service.respond,
    snapshot: service.snapshot,
    subscribe: service.subscribe,
    peerContext: service.peerContext,
    updateMetadata: service.updateMetadata,
    rename: (id: string, name: string) => service.updateMetadata(id, { name }),
    pin: (id: string, pinned = true) =>
      service.updateMetadata(id, { pinned_at: pinned ? service.now() : null }),
    archive: (id: string, archived = true) =>
      service.updateMetadata(id, {
        archived_at: archived ? service.now() : null,
      }),
    subscribeCatalog: (listener: () => void) => {
      service.catalogListeners.add(listener);
      return () => {
        service.catalogListeners.delete(listener);
      };
    },
    submitTurn: service.submitTurn,
    getTurn: (id: string) => service.repo.getTurn(id),
    turns: (id?: string) => service.repo.turns(id),
    bySource: (key: string) => service.repo.bySource(key),
    waitTurn: service.waitTurn,
    cancelTurn: service.cancelTurn,
    retryTurn: service.retryTurn,
    scan: service.scan,
    availableModels: service.availableModels,
    runAutomationResult: service.runAutomationResult,
    runAutomation: async (
      agentId: number,
      sessionId: string,
      prompt: string,
      sourceKey?: string,
    ): Promise<void> => {
      await service.runAutomationResult(agentId, sessionId, prompt, sourceKey);
    },
    start: service.startScanner,
    close: service.close,
  };
}
export type Sessions = ReturnType<typeof createSessions>;
