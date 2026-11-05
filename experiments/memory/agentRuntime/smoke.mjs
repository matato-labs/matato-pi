import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const runtime = fileURLToPath(new URL('.', import.meta.url));
const cache = join(runtime, '.cache');
const endpoint = 'http://127.0.0.1:18081';

async function requireFreePort() {
  const probe = createServer();
  probe.listen(18081, '127.0.0.1');
  await once(probe, 'listening');
  await new Promise((resolve) => probe.close(resolve));
}

async function waitReady(server) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    assert.equal(server.exitCode, null, 'Owned llama-server exited before readiness');
    assert.equal(server.signalCode, null, 'Owned llama-server was killed');
    const response = await fetch(`${endpoint}/health`, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (response?.ok) return;
    await delay(500);
  }
  throw new Error('llama-server did not become ready in 60 seconds');
}

async function runPi(fixture) {
  const child = spawn('bash', [join(runtime, 'piLocal.sh'), '--mode', 'json', '--tools', 'read',
    '--extension', join(runtime, 'smokeGuard.ts'),
    '--system-prompt', 'Use the read tool to read the requested file. Report its verification code exactly. Do not guess.',
    `Read ${fixture} with the read tool and return the verification code.`], {
    cwd: runtime,
    env: { ...process.env, MEMORY_SMOKE_FIXTURE: fixture },
    timeout: 180_000,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { errors += chunk; });
  const [code, signal] = await once(child, 'close');
  await writeFile(join(cache, 'piSmoke.jsonl'), output);
  await writeFile(join(cache, 'piSmoke.stderr.log'), errors);
  assert.equal(signal, null, `Pi timed out or was killed: ${signal}`);
  assert.equal(code, 0, `Pi exited with ${code}: ${errors}`);
  return output.trim().split('\n').map((line) => JSON.parse(line));
}

async function smoke() {
  await mkdir(join(cache, 'workspace'), { recursive: true });
  await requireFreePort();
  const serverLog = createWriteStream(join(cache, 'serverSmoke.log'));
  const server = spawn('bash', [join(runtime, 'server.sh')], { cwd: runtime, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.pipe(serverLog, { end: false });
  server.stderr.pipe(serverLog, { end: false });
  const started = Date.now();
  try {
    await waitReady(server);
    const response = await fetch(`${endpoint}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local-only-no-secret' },
      body: JSON.stringify({ model: 'qwen3-1.7b-local', messages: [{ role: 'user', content: 'Reply with the word READY.' }],
        max_tokens: 32, chat_template_kwargs: { enable_thinking: false } }),
      signal: AbortSignal.timeout(120_000),
    });
    assert.equal(response.status, 200);
    const chat = await response.json();
    await writeFile(join(cache, 'chatSmoke.json'), JSON.stringify(chat, null, 2));
    assert.match(chat.choices[0].message.content, /READY/);
    const verificationCode = `SYNTHETIC-${randomUUID()}`;
    const fixture = join(cache, 'workspace', 'fixture.txt');
    await writeFile(fixture, `Synthetic memory experiment. Verification code: ${verificationCode}\n`);
    const piStarted = Date.now();
    const events = await runPi(fixture);
    const calls = events.filter((event) => event.type === 'tool_execution_end');
    assert(calls.some((event) => event.toolName === 'read' && !event.isError && JSON.stringify(event.result).includes(verificationCode)),
      'Pi must execute read and obtain the synthetic code');
    const answers = events.filter((event) => event.type === 'message_end' && event.message?.role === 'assistant');
    const final = answers.at(-1)?.message;
    assert.equal(final?.stopReason, 'stop');
    assert(final.content.some((block) => block.type === 'text' && block.text.includes(verificationCode)),
      'Final model response must contain the code from the real tool result');
    const summary = { result: 'PASS', model: 'qwen3-1.7b-local', endpoint, verificationCode,
      realTool: 'read', toolExecutions: calls.length, piMs: Date.now() - piStarted,
      totalMs: Date.now() - started, usage: answers.map((event) => event.message.usage) };
    await writeFile(join(cache, 'smokeResult.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      const closed = once(server, 'close');
      server.kill('SIGTERM');
      await Promise.race([closed, delay(5000)]);
      if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
      await closed;
    }
    serverLog.end();
  }
}

await smoke();
