import {
  capText,
  VoicePromptConflict,
  type Sessions,
  type Turn,
} from '../../domain/sessions/index.ts';
import { maxVoicePromptCharacters, type VoiceReceipt } from '../../shared/speech.ts';
import type { HttpApp } from '../httpLifecycle.ts';
import { ApiError } from './errors.ts';
import { noStore, validate } from './input.ts';
import { object, text } from './schema.ts';

const path = '/api/ui/sessions/:id/voice/:utterance';
const params = object(
  {
    id: { ...text, minLength: 1 },
    utterance: {
      ...text,
      pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
    },
  },
  ['id', 'utterance'],
);

function receipt(turn: Turn): VoiceReceipt {
  const result = turn.result;
  const reply =
    turn.status === 'completed' && result?.role === 'assistant' && result.stopReason !== 'toolUse'
      ? typeof result.content === 'string'
        ? result.content
        : result.content
            ?.flatMap((block) => (block.type === 'text' ? [block.text] : []))
            .join('\n\n')
      : undefined;

  return { turn_id: turn.id, status: turn.status, ...(reply && { reply: capText(reply) }) };
}

/** Reconcile a lost acknowledgement with a read, not another prompt. */
export function registerVoiceTurns(app: HttpApp, sessions: Sessions) {
  app.put(
    path,
    noStore,
    validate<{ message: string }>(
      {
        params,
        query: object({}),
        body: object(
          { message: { ...text, pattern: '\\S', maxLength: maxVoicePromptCharacters } },
          ['message'],
        ),
      },
      { limit: 96 * 1024 },
    ),
    (c) => {
      if (c.req.raw.signal.aborted || c.env.outgoing.destroyed)
        throw new ApiError(408, 'Voice request cancelled.');

      const { id, utterance } = c.req.param();
      try {
        return c.json(
          receipt(sessions.submitVoicePrompt(id, utterance, c.req.valid('json').message.trim())),
          202,
        );
      } catch (error) {
        if (error instanceof VoicePromptConflict) throw new ApiError(409, error.message);
        throw error;
      }
    },
  );

  let waiting = 0;
  app.get(
    path,
    noStore,
    validate<never, { wait?: '1' }>({
      params,
      query: object({ wait: { const: '1' } }),
    }),
    async (c) => {
      const { id, utterance } = c.req.param();
      const find = () => {
        const turn = sessions.findVoicePrompt(id, utterance);
        if (!turn || turn.session_id !== id) throw new ApiError(404, 'Voice message not found.');
        return turn;
      };

      const turn = find();
      if (!c.req.valid('query').wait) return c.json(receipt(turn));
      if (waiting >= 16) throw new ApiError(429, 'Too many voice status requests.');

      const client = c.req.raw.signal;
      const deadline = AbortSignal.timeout(20_000);
      waiting++;
      try {
        await sessions.waitTurn(turn.id, { signal: AbortSignal.any([client, deadline]) });
      } catch {
        if (client.aborted) throw new ApiError(408, 'Voice status request cancelled.');
        if (!deadline.aborted)
          throw new ApiError(409, 'Voice status changed. Review the conversation.');
      } finally {
        waiting--;
      }
      return c.json(receipt(find()));
    },
  );
}
