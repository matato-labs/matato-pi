export interface RemoteConnection {
  id: string;
  name: string;
  origin: string;
}

export interface RemotePreferences {
  activeId: string;
  remotes: Array<RemoteConnection>;
}

export interface RemoteInput {
  id?: string;
  name: string;
  origin: string;
}

export interface WorkspaceState {
  targets: Array<Pick<RemoteConnection, 'id' | 'name'>>;
  loadedId: string | null;
  pendingId: string | null;
  local: boolean;
  error: string | null;
}

export interface DesktopBridge {
  readonly platform: NodeJS.Platform;
  readonly sandboxed: boolean;
  readonly contextIsolated: boolean;
  readonly workspaces: {
    state(): Promise<WorkspaceState>;
    connect(id: string): Promise<WorkspaceState>;
  };
  readonly notifyBotCompleted?: () => Promise<void>;
  readonly connections: {
    list(): Promise<RemotePreferences>;
    save(input: RemoteInput): Promise<RemotePreferences>;
    remove(id: string): Promise<RemotePreferences>;
  };
}

export const desktopChannels = {
  botCompleted: 'notifications:bot-completed',
  state: 'workspaces:state',
  connect: 'workspaces:connect',
  list: 'connections:list',
  save: 'connections:save',
  remove: 'connections:remove',
} as const;

declare global {
  interface Window {
    readonly desktop?: DesktopBridge;
  }
}
