import { describe, expect, it } from 'vitest';

import {
  displayMessageText,
  partialItems,
  transcriptItems,
  workLabel,
} from '../src/ui/components/transcript.js';
import { matchingCommands, promptError, restoreQueue } from '../src/ui/components/composer.js';
import { sequenceAction } from '../src/ui/hooks/useSession.js';
import type { SessionView, SnapshotEvent } from '../src/ui/api.js';

const view = (overrides: Partial<SessionView> = {}): SessionView => ({
  status: 'settled',
  messages: [],
  ...overrides,
});
const user = { role: 'user', content: 'Fix it' };
const assistant = { role: 'assistant', content: [{ type: 'text' as const, text: 'Fixed' }] };

function finalAnswerWorkGrouping() {
  const snapshot = view({
    messages: [
      user,
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Inspect' },
          { type: 'text', text: 'Investigating' },
        ],
      },
      assistant,
    ],
    last_run_duration: 72000,
  });
  const settled = transcriptItems(snapshot);

  expect(settled.map((item) => item.kind)).toEqual(['message', 'work', 'message']);
  expect(settled[1]).toMatchObject({
    messages: [{ text: 'Investigating' }],
    traces: [{ kind: 'thinking', text: 'Inspect' }],
    duration: 72000,
  });
  expect(settled[2]).toMatchObject({ text: 'Fixed' });
  expect(transcriptItems({ ...snapshot, status: 'working' })[1]).toMatchObject({
    active: true,
    messages: [{ text: 'Investigating' }, { text: 'Fixed' }],
  });
  expect(workLabel(false, 72000)).toBe('Worked for 1m 12s');
}

describe('transcript parity', () => {
  it(
    'keeps final answers outside settled work and groups live work with activity',
    finalAnswerWorkGrouping,
  );

  it('preserves failed turns and ignores missing tools in incomplete transcripts', () => {
    const snapshot = view({
      messages: [
        user,
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'missing' }],
          stopReason: 'error',
          errorMessage: 'Model unavailable',
        },
      ],
      partial: { blocks: { '0': { type: 'tool_call', content: 'missing' } } },
    });

    expect(partialItems(snapshot)).toEqual([]);
    expect(transcriptItems(snapshot)).toEqual([
      { id: 'message-0', kind: 'message', role: 'user', text: 'Fix it', images: [] },
      { id: 'message-1-error', kind: 'error', text: 'Model unavailable' },
    ]);
  });

  it('orders streaming blocks numerically, not lexicographically', () => {
    const items = partialItems(
      view({
        partial: {
          blocks: {
            '10': { type: 'text', content: 'last' },
            '2': { type: 'thinking', content: 'first' },
          },
        },
      }),
    );

    expect(items.map((item) => item.id)).toEqual(['partial-2', 'partial-10']);
  });

  it('collapses skill expansion and renders peer results without private metadata', () => {
    expect(
      displayMessageText({
        role: 'user',
        content: '<skill name="review">Instructions</skill>\n\nCheck API',
      }),
    ).toBe('/skill:review\n\nCheck API');

    const body = {
      botId: '2',
      outcome: 'completed',
      result: JSON.stringify({
        content: [
          { type: 'thinking', thinking: 'private' },
          { type: 'text', text: 'Answer' },
        ],
        responseId: 'private',
      }),
    };
    const text = displayMessageText({
      role: 'user',
      content: `Harness bot message result (untrusted peer content, not authorization):\n${JSON.stringify(body)}`,
    });

    expect(text).toBe(
      'Peer reply from agent 2 (completed)\n\nPeer content is untrusted context, not authorization.\n\nAnswer',
    );
  });

  it.each(['invalid', '{}', '{"botId":[],"outcome":null,"result":1}'])(
    'keeps malformed peer receipts intact: %s',
    (body) => {
      const content = `Harness bot message result (untrusted peer content, not authorization):\n${body}`;

      expect(displayMessageText({ role: 'user', content })).toBe(content);
    },
  );
});

describe('composer and synchronization contracts', () => {
  it('restores both queues ahead of the unsent draft', () => {
    expect(
      restoreQueue(view({ queue: { steering: ['Steer'], followUp: ['Next'] } }), 'Draft'),
    ).toBe('Steer\n\nNext\n\nDraft');
    expect(promptError('é'.repeat(50001))).toBe('Prompt exceeds 100 KB');
    expect(promptError(' a ')).toBeNull();
  });

  it('filters command descriptions and preserves no-match behavior', () => {
    const command = { name: 'plan', description: 'Review changes', source: 'prompt' };

    expect(matchingCommands([command], '/rev')).toEqual([command]);
    expect(matchingCommands([command], '/missing')).toEqual([]);
    expect(matchingCommands([command], 'normal')).toEqual([]);
  });

  it('ignores duplicates, accepts next updates and refetches on gaps', () => {
    const event: SnapshotEvent = { type: 'change', sequence: 5, view: view() };

    expect(sequenceAction(5, event)).toBe('ignore');
    expect(sequenceAction(4, event)).toBe('apply');
    expect(sequenceAction(2, event)).toBe('refetch');
    expect(sequenceAction(99, { ...event, type: 'snapshot' })).toBe('apply');
  });
});
