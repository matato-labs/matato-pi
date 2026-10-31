export interface RemoteConnection {
  id: string;
  name: string;
  origin: string;
}

export interface RemotePreferences {
  version: 1;
  activeId: string;
  remotes: Array<RemoteConnection>;
}

export interface RemoteState extends RemotePreferences {
  loadedId: string | null;
  pendingId: string | null;
  localRunning: boolean;
  error: string | null;
}

export interface RemoteInput {
  id?: string;
  name: string;
  origin: string;
}

export interface RemoteManagerBridge {
  state(): Promise<RemoteState>;
  save(input: RemoteInput): Promise<RemoteState>;
  remove(id: string): Promise<RemoteState>;
  connect(id: string): Promise<RemoteState>;
}

export const remoteChannels = {
  state: 'remotes:state',
  save: 'remotes:save',
  remove: 'remotes:remove',
  connect: 'remotes:connect',
  open: 'remotes:open',
} as const;
