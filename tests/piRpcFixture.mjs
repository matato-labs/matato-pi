const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');
let held;
let buffer = '';

function command(cmd) {
  if (cmd.type === 'get_available_models') {
    held = cmd;

    return;
  }
  if (cmd.type === 'get_state') {
    send({ type: 'response', id: cmd.id, success: true, data: { sessionId: 'second' } });
    send({
      type: 'response',
      id: held.id,
      success: true,
      data: { models: [{ id: 'first', provider: 'fixture' }] },
    });

    return;
  }
  if (cmd.type === 'get_commands') {
    process.stdout.write('[invalid json]\n');

    return;
  }
  if (cmd.type === 'get_messages') return;

  send({ type: 'response', id: cmd.id, success: true });
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;

  const lines = buffer.split('\n');

  buffer = lines.pop();

  for (const line of lines) if (line) command(JSON.parse(line));
});
process.stdin.on('end', () => process.exit(0));
