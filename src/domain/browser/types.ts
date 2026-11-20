import type { JsonValue, Session } from '../sessions/index.ts';
import type {
  BrowserFrame,
  BrowserInput,
  BrowserServerMessage,
  BrowserTab,
} from '../../shared/browser.ts';
import type { BrowserAdmission, BrowserController, BrowserScope } from './admission.ts';

export class BrowserLaunchFailure extends Error {
  constructor(readonly close: () => Promise<void>) {
    super('Browser launch cleanup unconfirmed');
  }
}

export interface BrowserDriver {
  list(): Promise<JsonValue>;
  call(name: string, args: JsonValue): Promise<JsonValue>;
  tabs(): Promise<Array<BrowserTab>>;
  detachBot(): Promise<void>;
  refreshBot(): Promise<void>;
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
  admission: BrowserAdmission;
  capacityBlocked?: boolean;
  driver?: BrowserDriver;
  starting?: Promise<BrowserDriver>;
  previousCleanup?: Promise<void>;
  cleanup?: Promise<void>;
  failedClose?: () => Promise<void>;
  tabs: Array<BrowserTab>;
  answeredDialogs?: Map<string, number>;
  viewers: Map<string, BrowserViewer>;
  lease?: {
    secret: string;
    viewerId: string;
    controller: BrowserController;
    expiresAt: number;
    ready: boolean;
    implicit: boolean;
  };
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
  send(message: BrowserServerMessage): boolean;
  end(): void;
  frame?: BrowserFrame;
  displayed?: number;
  displayedFrame?: BrowserDisplayFrame;
  sentFrames: Map<number, BrowserDisplayFrame>;
};
