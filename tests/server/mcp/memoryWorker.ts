import type { JsonObject } from '../../../src/domain/sessions/index.ts';
import { callLocal } from './localFixture.ts';

const controller = new AbortController();

type Command = { type: 'mutate'; params: JsonObject } | { type: 'cancel' };

process.on('message', async (command: Command) => {
  if (command.type === 'cancel') {
    controller.abort();
    return;
  }

  try {
    const text = await callLocal(
      process.argv[2],
      'memoryMutate',
      command.params,
      controller.signal,
    );
    process.send!({ ok: true, text }, () => process.disconnect!());
  } catch (error) {
    process.send!(
      { ok: false, text: error instanceof Error ? error.message : 'Worker failed' },
      () => process.disconnect!(),
    );
  }
});
process.send!('ready');
