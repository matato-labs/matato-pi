import { createInterface } from 'node:readline';
import { once } from 'node:events';

async function diagnosticFailure(mode) {
  const credential = process.env.FIXTURE_API_KEY;
  const bytes =
    mode === 'boundary'
      ? Buffer.from(credential + '.'.repeat(8193 - Buffer.byteLength(credential)))
      : Buffer.from(
          `Connection refused: ${credential}\nAuthorization: Bearer ${credential}\nRetry unavailable`,
        );

  for (const byte of bytes) {
    if (!process.stderr.write(Buffer.from([byte]))) await once(process.stderr, 'drain');
  }

  process.stderr.end(() => process.exit(1));
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line);

  if (command.type === 'prompt') {
    const message = command.message.replace(
      /^\[MATATO_PI_HOST_CONTEXT\]\n[^\n]*\n\[\/MATATO_PI_HOST_CONTEXT\]\n\n/,
      '',
    );

    void diagnosticFailure(message);

    return;
  }

  process.stdout.write(
    JSON.stringify({ type: 'response', id: command.id, success: true, data: {} }) + '\n',
  );
});
