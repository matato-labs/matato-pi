import { setImmediate } from 'node:timers/promises';

import type { PiWire } from './scenario.ts';

function writeChunk(bytes: Buffer): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    process.stdout.write(bytes, (error) => (error ? reject(error) : resolve()));
  });
}

export async function writeWire(records: Array<object>, wire: PiWire): Promise<void> {
  if (wire === 'malformedJson') return writeChunk(Buffer.from('{"type":!}\n'));

  for (const record of records) {
    const bytes = Buffer.from(`${JSON.stringify(record)}\r\n`);
    const split = bytes.findIndex((byte) => byte >= 0xc0) + 1;
    if (split) {
      await writeChunk(bytes.subarray(0, split));
      await setImmediate();
    }
    await writeChunk(bytes.subarray(split));
    await setImmediate();
  }
}
