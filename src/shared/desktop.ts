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

export interface MountFolders {
  data: string;
  pi: string;
}

export interface SetupState {
  folders: MountFolders | null;
  localOrigin: string;
  error: string | null;
  remotes: Array<RemoteConnection>;
  canImport: boolean;
  remote: boolean;
}

export interface SetupBridge {
  state(): Promise<SetupState>;
  save(input: RemoteInput): Promise<RemotePreferences>;
  remove(id: string): Promise<RemotePreferences>;
  choose(folder: keyof MountFolders): Promise<SetupState>;
  start(): Promise<void>;
  importLegacy(): Promise<SetupState>;
}

export interface DesktopBridge {
  readonly platform: NodeJS.Platform;
  readonly sandboxed: boolean;
  readonly contextIsolated: boolean;
  readonly workspaces: {
    state(): Promise<WorkspaceState>;
    openSetup(): Promise<void>;
    connect(id: string): Promise<WorkspaceState>;
  };
  readonly notifyBotCompleted?: () => Promise<void>;
}

export const desktopChannels = {
  setupState: 'setup:state',
  choose: 'setup:choose',
  start: 'setup:start',
  importLegacy: 'setup:import',
  botCompleted: 'notifications:bot-completed',
  state: 'workspaces:state',
  connect: 'workspaces:connect',
  openSetup: 'workspaces:setup',
  save: 'connections:save',
  remove: 'connections:remove',
} as const;

declare global {
  interface Window {
    readonly desktop?: DesktopBridge;
    readonly matatoSetup?: SetupBridge;
  }
}
