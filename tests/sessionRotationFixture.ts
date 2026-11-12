import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import type { Message, PiPort, RuntimeStart } from '../src/domain/sessions/index.ts';

/** Persist provider usage through the same transcript and runtime paths as a real bot. */
export function rotationPi() {
  const starts: Array<RuntimeStart> = [];
  let usage = 500;
  let error: string | undefined;
  let contextWindow: number | undefined = 1000;
  let stopFailure = false;

  const pi: PiPort = {
    start(options) {
      starts.push(options);
      let parent: string | null = null;

      const save = (message: Message) => {
        const id = randomUUID();
        appendFileSync(
          options.session.session_file!,
          JSON.stringify({
            type: 'message',
            id,
            parentId: parent,
            message,
          }) + '\n',
        );
        parent = id;
        options.onEvent({ type: 'message_end', message });
      };

      return {
        async request(command) {
          if (command.type === 'get_state')
            return {
              type: 'response',
              success: true,
              data: { model: { id: 'test', provider: 'fixture', contextWindow } },
            };

          if (command.type === 'prompt')
            queueMicrotask(() => {
              options.onEvent({ type: 'agent_start' });
              save({ role: 'user', content: command.message });
              save({
                role: 'assistant',
                content: 'Result',
                stopReason: error ? 'error' : 'stop',
                errorMessage: error,
                usage: { input: usage - 10, output: 10 },
              });
              options.onEvent({ type: 'agent_settled' });
            });

          return { type: 'response', success: true, data: {} };
        },
        async stop() {
          if (stopFailure) throw new Error('Shutdown unconfirmed');
        },
        async respond() {},
        setGeneration() {},
      };
    },
    async discoverModels() {
      return [];
    },
    async close() {},
  };

  return {
    pi,
    starts,
    setUsage: (value: number) => {
      usage = value;
    },
    setError: (value: string | undefined) => {
      error = value;
    },
    setContextWindow: (value: number | undefined) => {
      contextWindow = value;
    },
    setStopFailure: (value: boolean) => {
      stopFailure = value;
    },
  };
}
