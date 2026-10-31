import { createInterface } from 'node:readline';

createInterface({ input: process.stdin }).once('line', (line) => {
  const command = JSON.parse(line);
  const response = JSON.stringify({
    type: 'response',
    id: command.id,
    success: true,
    data: { sessionId: 'fixture終😀\u2028\u2029' },
  });
  const textOffset = response.indexOf('fixture');
  const records = {
    response,
    event: '{"type":"agent_settled"}',
    incomplete: response.slice(0, -1),
    malformed: '[invalid json]',
    nonObject: '[]',
    invalidResponse: JSON.stringify({ type: 'response', id: command.id, success: 'true' }),
    invalidEvent: '{"type":"message_end","message":{"role":false}}',
    invalidUtf8: Buffer.concat([
      Buffer.from(response.slice(0, textOffset)),
      Buffer.from([0xff]),
      Buffer.from(response.slice(textOffset)),
    ]),
    truncatedUtf8: Buffer.concat([
      Buffer.from('{"type":"agent_settled","text":"'),
      Buffer.from([0xf0, 0x9f]),
    ]),
    priorFailure: '[]\n{"type":"agent_settled"}',
    unmatched: JSON.stringify({ type: 'response', id: 'unmatched', success: true }),
  };

  process.stdout.end(
    Buffer.concat([
      Buffer.from('{"type":"agent_start"}\n'),
      Buffer.from(records[process.argv[2]]),
      Buffer.from(process.argv[3] ?? ''),
    ]),
    () => process.exit(0),
  );
});
