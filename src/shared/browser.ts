export type BrowserStatus =
  | 'not-started'
  | 'starting'
  | 'watching'
  | 'waiting-for-control'
  | 'human-control'
  | 'disconnected'
  | 'returning'
  | 'uncertain'
  | 'unsupported'
  | 'crashed'
  | 'ended';

export type BrowserDialog = {
  id: number;
  type: 'alert' | 'beforeunload' | 'confirm' | 'prompt';
  message: string;
  defaultValue: string;
};

export type BrowserTab = {
  targetId: string;
  title: string;
  url: string;
  loading?: boolean;
  botSelected?: boolean;
  dialog?: BrowserDialog;
};

export type BrowserState = {
  sessionId: string;
  generation: string | null;
  browserId: string | null;
  status: BrowserStatus;
  unavailableReason?: 'capacity';
  tabs: Array<BrowserTab>;
  viewport: { width: 1280; height: 720; deviceScaleFactor: 1 };
};

export type BrowserMetadata = BrowserState;

export type BrowserRuntimeScope = { generation: string; browserId: string };

export type BrowserFrame = {
  generation: string;
  browserId: string;
  targetId: string;
  sequence: number;
  capturedAt: number;
  width: 1280;
  height: 720;
  jpeg: string;
};

export function isBrowserKey(key: string): boolean {
  return (
    [
      'Enter',
      'Tab',
      'Escape',
      'Backspace',
      'Delete',
      'ArrowLeft',
      'ArrowRight',
      'ArrowUp',
      'ArrowDown',
      'Home',
      'End',
      'PageUp',
      'PageDown',
      'Space',
      'Shift',
    ].includes(key) || /^[\x21-\x7e]$/.test(key)
  );
}

export type BrowserInput =
  | {
      kind: 'pointer';
      action: 'move' | 'down' | 'up' | 'cancel';
      x: number;
      y: number;
      button: 'left' | 'right';
    }
  | { kind: 'scroll'; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: 'key'; action: 'down' | 'up'; key: string }
  | { kind: 'text'; text: string }
  | { kind: 'dialog'; dialogId: number; accept: boolean; text?: string };

export function isBrowserRelease(input: BrowserInput): boolean {
  return (
    (input.kind === 'key' && input.action === 'up') ||
    (input.kind === 'pointer' && (input.action === 'up' || input.action === 'cancel'))
  );
}

export type BrowserFrameScope = Pick<
  BrowserFrame,
  'generation' | 'browserId' | 'targetId' | 'sequence'
>;

// Pointer coordinates are viewport pixels, not panel pixels. The renderer maps
// (panel - offset) / scale; scale and offsets describe that same displayed frame.
export type BrowserClientMessage =
  | { type: 'admit'; token: string }
  | { type: 'visible'; visible: boolean }
  | { type: 'select'; targetId: string }
  | ({ type: 'displayed' } & BrowserFrameScope)
  | { type: 'take' }
  | { type: 'return'; lease: string }
  | ({
      type: 'input';
      lease?: string;
      scale: number;
      offsetX: number;
      offsetY: number;
      input: BrowserInput;
    } & BrowserFrameScope);

export type BrowserServerMessage =
  | { type: 'state'; state: BrowserState; targetId: string; viewerId: string; controller: boolean }
  | ({ type: 'frame' } & BrowserFrame)
  | { type: 'lease'; lease: string; targetId: string }
  | { type: 'error'; code: 'browser_unavailable' | 'invalid_message' | 'control_unavailable' }
  | { type: 'ended' };

// POST admission has an empty body. Tokens expire after 30 seconds and are used
// once, as the first socket message within 3 seconds. Never put tokens in URLs.
export type BrowserViewerAdmission = { token: string; expiresAt: number };
