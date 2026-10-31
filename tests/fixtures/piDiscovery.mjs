import { appendFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [mode, capture, requests] = process.argv.slice(2, 5);

writeFileSync(capture, JSON.stringify({ pid: process.pid, args: process.argv.slice(5) }));
// This fixture stays alive after stdin/TERM so rejected tree signals expose real retained ownership.
setInterval(() => {}, 60_000);
process.on('SIGTERM', () => {});
createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line);

  appendFileSync(requests, `${line}\n`);

  if (mode === 'silent') return;
  if (mode === 'malformed') {
    process.stdout.write('[]\n');

    return;
  }

  const response =
    mode === 'error'
      ? { type: 'response', id: command.id, success: false, error: 'Fixture discovery rejected' }
      : {
          type: 'response',
          id: command.id,
          success: true,
          data: { models: [{ id: 'fixture', provider: 'fixture' }] },
        };

  process.stdout.write(`${JSON.stringify(response)}\n`);
});
