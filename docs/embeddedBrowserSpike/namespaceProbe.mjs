import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, writeFile, readlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const directory = process.argv[2];
let hostRequests = 0;
const server = createServer((_request, response) => {
  hostRequests++;
  response.end('OWNED_HOST_FIXTURE');
});
server.on('upgrade', (_request, socket) => {
  hostRequests++;
  socket.destroy();
});
await new Promise((resolve) => server.listen(0, '::', resolve));
const port = server.address().port;
const urls = [
  `http://127.0.0.1:${port}/probe`,
  `http://[::1]:${port}/probe`,
  `http://control.fixture.invalid:${port}/probe`,
];
const baseline = await fetch(urls[0]);
assert.equal(await baseline.text(), 'OWNED_HOST_FIXTURE');
hostRequests = 0;
await writeFile(
  `${directory}/hosts`,
  '127.0.0.1 localhost control.fixture.invalid\n::1 localhost\n',
);
await writeFile(
  `${directory}/fixtureServer.py`,
  `from http.server import BaseHTTPRequestHandler, HTTPServer\nclass Handler(BaseHTTPRequestHandler):\n def do_GET(self):\n  if self.path == '/redirect':\n   self.send_response(302); self.send_header('Location', '${urls[0]}'); self.end_headers(); return\n  self.send_response(200); self.send_header('Content-Type', 'text/html'); self.end_headers(); self.wfile.write(b'<title>OWNED_NAMESPACE_FIXTURE</title><body>OWNED_NAMESPACE_FIXTURE</body>')\n def log_message(self, *args): pass\nHTTPServer(('127.0.0.1', 18080), Handler).serve_forever()\n`,
);
const base = [
  '--unshare-user',
  '--unshare-net',
  '--unshare-pid',
  '--unshare-ipc',
  '--unshare-uts',
  '--die-with-parent',
  '--new-session',
  '--clearenv',
  '--setenv',
  'HOME',
  '/home/spike',
  '--setenv',
  'PATH',
  '/usr/bin',
  '--ro-bind',
  '/usr',
  '/usr',
  '--symlink',
  'usr/lib',
  '/lib',
  '--symlink',
  'usr/lib',
  '/lib64',
  '--symlink',
  'usr/bin',
  '/bin',
  '--proc',
  '/proc',
  '--dev',
  '/dev',
  '--tmpfs',
  '/tmp',
  '--dir',
  '/home/spike',
  '--dir',
  '/etc',
  '--ro-bind',
  '/etc/fonts',
  '/etc/fonts',
  '--ro-bind',
  `${directory}/hosts`,
  '/etc/hosts',
  '--ro-bind',
  `${directory}/fixtureServer.py`,
  '/run/fixtureServer.py',
  '--chdir',
  '/home/spike',
];
const flags = [
  '--headless',
  '--disable-gpu',
  '--disable-background-networking',
  '--no-first-run',
  '--no-default-browser-check',
  '--user-data-dir=/tmp/profile',
  '--allow-chrome-scheme-url',
  '--remote-debugging-pipe',
];
const command = [
  '/bin/sh',
  '-c',
  '/usr/bin/python3 /run/fixtureServer.py & exec /usr/bin/chromium "$@"',
  'namespace-fixture',
  ...flags,
];
console.log(
  JSON.stringify({ kind: 'command', executable: '/usr/bin/bwrap', args: [...base, ...command] }),
);
for (const args of [
  ['/usr/bin/ip', '-brief', 'address'],
  ['/usr/bin/ip', 'route', 'get', '169.254.169.254'],
  ['/usr/bin/ip', '-6', 'route', 'get', 'fd00:ec2::254'],
  ...urls.map((url) => ['/usr/bin/curl', '--noproxy', '*', '--max-time', '2', url]),
]) {
  const result = spawnSync('/usr/bin/bwrap', [...base, ...args], {
    encoding: 'utf8',
    timeout: 5000,
    env: { PATH: '/usr/bin' },
  });
  console.log(
    JSON.stringify({
      kind: 'namespace-diagnostic',
      args,
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    }),
  );
}
const child = spawn('/usr/bin/bwrap', [...base, ...command], {
  env: { PATH: '/usr/bin' },
  stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
});
let stderr = '';
child.stderr.on('data', (chunk) => {
  stderr += chunk;
});
let nextId = 0;
const pending = new Map();
let buffer = '';
child.stdio[4].on('data', (chunk) => {
  buffer += chunk;
  for (let end; (end = buffer.indexOf('\0')) >= 0;) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (pending.has(message.id)) pending.get(message.id)(message);
  }
});
async function cdp(method, params = {}, sessionId) {
  const id = ++nextId;
  const response = new Promise((resolve) => pending.set(id, resolve));
  child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  const message = await Promise.race([
    response,
    delay(10000).then(() => {
      throw new Error(`CDP deadline: ${method}`);
    }),
  ]);
  pending.delete(id);
  if (message.error) throw new Error(JSON.stringify(message.error));
  return message.result;
}
const ownedPids = new Set();
async function ownedDiagnostics(pid) {
  ownedPids.add(pid);
  try {
    const status = await readFile(`/proc/${pid}/status`, 'utf8');
    const children = await readFile(`/proc/${pid}/task/${pid}/children`, 'utf8');
    const namespaces = {};
    for (const type of ['user', 'pid', 'net', 'mnt']) {
      try {
        namespaces[type] = await readlink(`/proc/${pid}/ns/${type}`);
      } catch (error) {
        namespaces[type] = error.code;
      }
    }
    console.log(
      JSON.stringify({
        kind: 'owned-process',
        pid,
        status: status
          .split('\n')
          .filter((line) =>
            /^(Name|Pid|PPid|NSpid|Uid|Gid|CapEff|NoNewPrivs|Seccomp|Seccomp_filters):/.test(line),
          ),
        namespaces,
      }),
    );
    for (const id of children.trim().split(/\s+/).filter(Boolean))
      await ownedDiagnostics(Number(id));
  } catch (error) {
    console.log(JSON.stringify({ kind: 'owned-process-unavailable', pid, code: error.code }));
  }
}
try {
  console.log(JSON.stringify({ kind: 'version', result: await cdp('Browser.getVersion') }));
  const { targetId } = await cdp('Target.createTarget', { url: 'chrome://sandbox' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  let sandbox;
  for (let attempt = 0; attempt < 50; attempt++) {
    sandbox = await cdp(
      'Runtime.evaluate',
      { expression: 'document.body?.innerText', returnByValue: true },
      sessionId,
    );
    if (sandbox.result.value?.includes('adequately sandboxed')) break;
    await delay(100);
  }
  console.log(JSON.stringify({ kind: 'sandbox-status', result: sandbox }));
  assert.match(sandbox.result.value, /Layer 1 Sandbox\s+Namespace/);
  assert.match(sandbox.result.value, /Seccomp-BPF sandbox\s+Yes/);
  await cdp('Page.enable', {}, sessionId);
  await cdp('Page.navigate', { url: 'http://127.0.0.1:18080/' }, sessionId);
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = await cdp(
      'Runtime.evaluate',
      { expression: 'document.title', returnByValue: true },
      sessionId,
    );
    if (result.result.value === 'OWNED_NAMESPACE_FIXTURE') break;
    await delay(100);
  }
  const expression = `Promise.all(${JSON.stringify(urls)}.map(async url => { try { await fetch(url, { mode: 'no-cors', signal: AbortSignal.timeout(2000) }); return { url, outcome: 'REACHED' }; } catch (error) { return { url, outcome: error.name }; } }))`;
  const fetchResult = await cdp(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  console.log(JSON.stringify({ kind: 'browser-fetch', result: fetchResult }));
  assert.ok(fetchResult.result.value.every((result) => result.outcome !== 'REACHED'));
  const wsExpression = `Promise.all(${JSON.stringify(urls.map((url) => url.replace('http:', 'ws:')))}.map(url => new Promise(resolve => { const socket = new WebSocket(url); const timer = setTimeout(() => { socket.close(); resolve({url, outcome:'timeout'}); }, 2000); socket.onopen = () => { clearTimeout(timer); socket.close(); resolve({url, outcome:'REACHED'}); }; socket.onerror = () => { clearTimeout(timer); resolve({url, outcome:'error'}); }; })))`;
  const websocketResult = await cdp(
    'Runtime.evaluate',
    { expression: wsExpression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  console.log(JSON.stringify({ kind: 'browser-websocket', result: websocketResult }));
  assert.ok(websocketResult.result.value.every((result) => result.outcome !== 'REACHED'));
  const imageResult = await cdp(
    'Runtime.evaluate',
    {
      expression: `Promise.all(${JSON.stringify(urls)}.map(url => new Promise(resolve => { const image = new Image(); image.onload = () => resolve({url,outcome:'loaded'}); image.onerror = () => resolve({url,outcome:'error'}); image.src=url; })))`,
      returnByValue: true,
      awaitPromise: true,
    },
    sessionId,
  );
  console.log(JSON.stringify({ kind: 'browser-image-subrequests', result: imageResult }));
  for (const url of [...urls, 'http://127.0.0.1:18080/redirect']) {
    const result = await cdp('Page.navigate', { url }, sessionId);
    console.log(JSON.stringify({ kind: 'browser-navigation', url, result }));
    assert.equal(result.errorText, 'net::ERR_CONNECTION_REFUSED');
  }
  await ownedDiagnostics(child.pid);
  console.log(JSON.stringify({ kind: 'host-fixture-hits-after-baseline', count: hostRequests }));
  assert.equal(hostRequests, 0);
  await cdp('Browser.close');
} finally {
  child.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), delay(2000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  await delay(300);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await writeFile(`${directory}/pipe.stderr`, stderr);
  const remaining = [];
  for (const pid of ownedPids) {
    try {
      process.kill(pid, 0);
      remaining.push(pid);
    } catch {}
  }
  console.log(
    JSON.stringify({
      kind: 'cleanup',
      remainingOwnedPids: remaining,
      hostListenerClosed: !server.listening,
      profiles: 'tmpfs /tmp destroyed with private mount/PID namespace',
    }),
  );
  assert.deepEqual(remaining, []);
}
