import type { JsonValue, Session } from '../sessions/index.ts';
import type {
  BrowserFrame,
  BrowserInput,
  BrowserServerMessage,
  BrowserTab,
} from '../../shared/browser.ts';
export type BrowserScope = Readonly<{
  workspaceId: string;
  sessionId: string;
  generation: string;
  browserId: string;
}>;

const startupMessages = {
  host: 'Use non-root Linux with user namespaces, Bubblewrap, system Chromium, fonts, CA roots and the reference merged system layout.',
  launch: 'Check that the host permits Bubblewrap and nested Chromium sandbox startup.',
  connection:
    'Could not initialize browser controls. Check system Chromium compatibility with Playwright.',
  sandbox: 'Chromium sandbox verification failed. Check namespace and seccomp support.',
  cleanup: 'Browser launch cleanup unconfirmed. End the affected runtime before restarting it.',
} as const;

export class BrowserStartupError extends Error {
  constructor(reason: keyof typeof startupMessages) {
    super(`Browser unavailable. ${startupMessages[reason]}`);
  }
}

export class BrowserLaunchFailure extends BrowserStartupError {
  constructor(readonly close: () => Promise<void>) {
    super('cleanup');
  }
}

export interface BrowserDriver {
  list(): Promise<JsonValue>;
  call(name: string, args: JsonValue): Promise<JsonValue>;
  tabs(): Promise<Array<BrowserTab>>;
  openLink(url: URL): Promise<string>;
  closeTab(targetId: string): Promise<void>;
  releaseInputs(targetId: string): Promise<void>;
  input(targetId: string, input: BrowserInput): Promise<void>;
  capture(
    targetIds: Array<string>,
    frame: (frame: Omit<BrowserFrame, 'generation' | 'browserId' | 'sequence'>) => void,
  ): Promise<void>;
  close(): Promise<void>;
}

export type BrowserDependencies = {
  workspaceId: string;
  available?(session: Session): boolean;
  launch(scope: BrowserScope, changed: () => void): Promise<BrowserDriver>;
  now(): number;
  secret(): string;
};

export type BrowserOwner = {
  session: Session;
  generation: string;
  botGeneration: string;
  scope: BrowserScope;
  status:
    | 'not-started'
    | 'starting'
    | 'watching'
    | 'unsupported'
    | 'crashed'
    | 'uncertain'
    | 'ended';
  botWork?: Promise<JsonValue>;
  capacityBlocked?: boolean;
  driver?: BrowserDriver;
  starting?: Promise<BrowserDriver>;
  previousCleanup?: Promise<void>;
  cleanup?: Promise<void>;
  failedClose?: () => Promise<void>;
  tabs: Array<BrowserTab>;
  answeredDialogs?: Map<string, number>;
  viewers: Map<string, BrowserViewer>;
  sequence: number;
  inspectedAt?: number;
  inspecting?: boolean;
  closed: boolean;
};

export type BrowserDisplayFrame = Pick<
  BrowserFrame,
  'generation' | 'browserId' | 'targetId' | 'sequence' | 'capturedAt'
>;

export type BrowserViewer = {
  id: string;
  owner: BrowserOwner;
  targetId: string;
  visible: boolean;
  inputWork?: Promise<void>;
  sentInput?: boolean;
  send(message: BrowserServerMessage): boolean;
  end(): void;
  frame?: BrowserFrame;
  displayed?: number;
  displayedFrame?: BrowserDisplayFrame;
  sentFrames: Map<number, BrowserDisplayFrame>;
};
