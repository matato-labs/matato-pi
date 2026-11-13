import type {
  BotListing as DomainBotListing,
  MessageReceipt as DomainMessageReceipt,
  SendMessageParams,
  ThreadListing as DomainThreadListing,
} from '../../../src/domain/botMessages/index.ts';
import type { JsonObject } from '../../../src/domain/sessions/types.ts';
import type { Snapshot } from '../../../src/shared/apiTypes.ts';
import { createConversation } from '../fixtures.ts';
import type { MockRequest, MockTurn } from '../pi/scenario.ts';
import type { TestBed } from '../testBed.ts';

export type BotListing = DomainBotListing & JsonObject;
export type MessageReceipt = DomainMessageReceipt & JsonObject;
export type ThreadListing = DomainThreadListing & JsonObject;

export type BotConversation = Awaited<ReturnType<typeof createConversation>>;

export async function createBotPair(bed: TestBed) {
  const [sender, recipient] = await Promise.all([
    createConversation(bed, { name: 'Trip planner' }),
    createConversation(bed, { name: 'Museum researcher' }),
  ]);
  return { sender, recipient };
}

export function botMessage(
  recipient: BotConversation,
  overrides: Partial<SendMessageParams> = {},
): MockRequest {
  return {
    path: '/api/internal/bot-messages',
    method: 'POST',
    json: {
      bot_ids: [String(recipient.agent.id)],
      message: 'Research Berlin museums.',
      ...overrides,
    },
  };
}

export function holdForConfirmation(text = 'The held work is complete.'): MockTurn {
  return {
    hold: true,
    text,
    events: [{ type: 'extension_ui_request', id: 'hold', method: 'confirm', title: 'Continue?' }],
  };
}

export async function submitPrompt(
  bed: TestBed,
  sessionId: string,
  message = 'Plan a Berlin weekend.',
): Promise<void> {
  const response = await bed.request(`/api/ui/sessions/${sessionId}/command`, {
    method: 'POST',
    json: { type: 'prompt', message },
  });
  if (response.status !== 204)
    throw new Error(`Prompt rejected: ${response.status} ${await response.text()}`);
}

export async function confirmTurn(bed: TestBed, sessionId: string): Promise<void> {
  const response = await bed.request(`/api/ui/sessions/${sessionId}/respond`, {
    method: 'POST',
    json: { type: 'extension_ui_response', id: 'hold', confirmed: true },
  });
  if (response.status !== 204)
    throw new Error(`Dialog rejected: ${response.status} ${await response.text()}`);
}

export function snapshot(bed: TestBed, sessionId: string): Promise<Snapshot> {
  return bed.json(`/api/ui/sessions/${sessionId}/snapshot`);
}

export function recordsFor(bed: TestBed, sessionId: string) {
  const records = bed.pi.records();
  const pids = new Set(
    records.flatMap((record) =>
      record.type === 'start' && record.sessionId === sessionId ? [record.pid] : [],
    ),
  );
  return records.filter((record) => pids.has(record.pid));
}

export function promptsFor(bed: TestBed, sessionId: string) {
  return recordsFor(bed, sessionId).flatMap((record) =>
    record.type === 'command' && record.command.type === 'prompt' ? [record.command] : [],
  );
}

export function httpResults(bed: TestBed, sessionId: string) {
  return recordsFor(bed, sessionId).filter((record) => record.type === 'http');
}
