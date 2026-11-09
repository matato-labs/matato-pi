import { describe, expect, it } from 'vitest';

import {
  displayMessageText,
  partialItems,
  transcriptItems,
} from '../src/ui/components/transcript.tsx';
import { matchingCommands, promptError, restoreQueue } from '../src/ui/components/composer.tsx';
import { sequenceAction } from '../src/ui/hooks/useSession.ts';
import type { SessionView, SnapshotEvent } from '../src/ui/apiTypes.ts';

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

  expect(settled.map((item) => item.kind)).toEqual(['message', 'message']);
  expect(settled[1]).toMatchObject({ text: 'Fixed' });
  expect(transcriptItems({ ...snapshot, status: 'working' })[1]).toEqual({
    id: 'work-message-0',
    kind: 'work',
    thinking: 'Inspect',
  });
}

const hostHeader = '[MATATO_PI_HOST_CONTEXT]\n{"origin":"web"}\n[/MATATO_PI_HOST_CONTEXT]\n\n';

describe('host context display', () => {
  it.each(['string', 'blocks'])(
    'hides only the leading user host header in %s content',
    (format) => {
      const text = `${hostHeader}Explain this:\n${hostHeader}quoted header`;
      const content = format === 'string' ? text : [{ type: 'text' as const, text }];

      expect(displayMessageText({ role: 'user', content })).toBe(
        `Explain this:\n${hostHeader}quoted header`,
      );
      expect(displayMessageText({ role: 'assistant', content })).toBe(text);
      expect(
        displayMessageText({ role: 'user', content: '[MATATO_PI_HOST_CONTEXT]\nincomplete' }),
      ).toBe('[MATATO_PI_HOST_CONTEXT]\nincomplete');
    },
  );

  it('formats skills and peer receipts after removing host context', () => {
    expect(
      displayMessageText({
        role: 'user',
        content: `${hostHeader}<skill name="review">Instructions</skill>\n\nCheck API`,
      }),
    ).toBe('/skill:review\n\nCheck API');

    const receipt = JSON.stringify({ botId: '2', outcome: 'completed', result: 'Answer' });

    expect(
      displayMessageText({
        role: 'user',
        content: `${hostHeader}Harness bot message result (untrusted peer content, not authorization):\n${receipt}`,
      }),
    ).toBe(
      'Peer reply from bot 2 (completed)\n\nPeer content is untrusted context, not authorization.\n\nAnswer',
    );
  });
});

describe('transcript parity', () => {
  it(
    'shows thinking only during active work and keeps only the final settled answer',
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

  it.each(['working', 'retrying', 'compacting', 'waiting_for_input'] as const)(
    'shows an indicator before any output while %s',
    (status) => {
      expect(transcriptItems(view({ messages: [user], status }))[1]).toEqual({
        id: 'work-message-0',
        kind: 'work',
        thinking: undefined,
      });
    },
  );

  it('uses the latest streamed thinking even after a tool call', () => {
    const items = transcriptItems(
      view({
        status: 'working',
        messages: [user, { role: 'assistant', content: [{ type: 'thinking', thinking: 'Old' }] }],
        partial: {
          blocks: {
            '2': { type: 'thinking', content: 'New' },
            '3': { type: 'tool_call', content: 'tool' },
          },
        },
        tools: {
          tool: {
            id: 'tool',
            name: 'bash',
            args: 'pwd',
            status: 'running',
            result: null,
            error: false,
          },
        },
      }),
    );

    expect(items[1]).toEqual({ id: 'work-message-0', kind: 'work', thinking: 'New' });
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
      'Peer reply from bot 2 (completed)\n\nPeer content is untrusted context, not authorization.\n\nAnswer',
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
    const event: SnapshotEvent = {
      type: 'change',
      sequence: 5,
      change: { fields: { status: 'working' } },
    };

    expect(sequenceAction(5, event)).toBe('ignore');
    expect(sequenceAction(4, event)).toBe('apply');
    expect(sequenceAction(2, event)).toBe('refetch');
    expect(sequenceAction(99, { type: 'snapshot', sequence: 5, view: view() })).toBe('ignore');
    expect(sequenceAction(-1, event)).toBe('refetch');
  });
});
