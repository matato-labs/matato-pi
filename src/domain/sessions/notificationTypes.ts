import type { SessionChange } from '../../shared/apiTypes.ts';

import type {
  DialogRequest,
  DiscoverableCommand,
  PiEvent,
  SessionRecord,
  Snapshot,
  Turn,
} from './types.ts';

export type SessionUpdate =
  | { type: 'event'; event: PiEvent }
  | { type: 'hint'; event: DialogRequest }
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'resync' | 'view_changed' }
  | { type: 'dialog_cleared' }
  | { type: 'command_error' | 'commands_failed' | 'exit'; error: string }
  | { type: 'commands_ready'; commands: Array<DiscoverableCommand> }
  | { type: 'turn'; turn: Turn };

export type SessionNotification = {
  sessionId: string;
  sequence: number;
  update: SessionUpdate;
  change?: SessionChange;
  metadata?: SessionRecord;
};
