import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const directory = process.argv[2];
let hostRequests = 0;
const host = createServer((_request, response) => {
  hostRequests++;
  response.end('OWNED_HOST_ONLY');
});
host.on('upgrade', (_request, socket) => {
  hostRequests++;
  socket.destroy();
});
await new Promise((resolve) => host.listen(0, '127.0.0.1', resolve));
const port = host.address().port;
assert.equal(await (await fetch(`http://127.0.0.1:${port}/baseline`)).text(), 'OWNED_HOST_ONLY');
hostRequests = 0;
const decisions = [];
const proxy = createServer((request, response) => {
  const target = new URL(request.url);
  const allowed = target.protocol === 'http:' && target.hostname === 'fixture.invalid';
  decisions.push({
    method: request.method,
    url: request.url.split(/[?#]/)[0],
    decision: allowed ? 'fixture-only' : 'denied',
  });
  if (!allowed) {
    response.writeHead(403);
    response.end('DENIED_FIXTURE_GATEWAY');
    return;
  }
  if (target.pathname === '/redirect') {
    response.writeHead(302, { Location: `http://127.0.0.1:${port}/redirected` });
    response.end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html' });
  response.end(
    `<title>OWNED_GATEWAY_FIXTURE</title><body>OWNED_GATEWAY_FIXTURE<script>window.results=[];fetch('http://127.0.0.1:${port}/fetch',{mode:'no-cors'}).then(()=>results.push('fetch-completed'),()=>results.push('fetch-failed'));const ws=new WebSocket('ws://127.0.0.1:${port}/websocket');ws.onerror=()=>results.push('ws-failed');setTimeout(()=>{document.body.append(JSON.stringify(results));},500);</script><img src="http://127.0.0.1:${port}/image"><iframe src="http://fixture.invalid/redirect"></iframe><iframe src="http://127.0.0.1:${port}/navigation"></iframe></body>`,
  );
});
function denyTunnel(request, socket) {
  decisions.push({ method: request.method, url: request.url, decision: 'denied' });
  socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
}
proxy.on('connect', denyTunnel);
proxy.on('upgrade', denyTunnel);
const socketPath = `${directory}/gateway.sock`;
await new Promise((resolve) => proxy.listen(socketPath, resolve));
await chmod(socketPath, 0o600);
const previous = JSON.parse((await readFile(`${directory}/probe.jsonl`, 'utf8')).split('\n')[0]);
const base = previous.args.slice(0, previous.args.indexOf('/bin/sh'));
base.push('--ro-bind', socketPath, '/run/gateway.sock');
const flags = [
  '--headless',
  '--disable-gpu',
  '--disable-background-networking',
  '--no-first-run',
  '--no-default-browser-check',
  '--user-data-dir=/tmp/profile',
  '--proxy-server=http://127.0.0.1:18081',
  '--proxy-bypass-list=<-loopback>',
  '--virtual-time-budget=3000',
  '--dump-dom',
  'http://fixture.invalid/',
];
const args = [
  ...base,
  '/bin/sh',
  '-c',
  '/usr/bin/socat TCP4-LISTEN:18081,bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/run/gateway.sock & exec /usr/bin/chromium "$@"',
  'gateway-fixture',
  ...flags,
];
console.log(JSON.stringify({ kind: 'command', executable: '/usr/bin/bwrap', args }));
const child = spawn('/usr/bin/bwrap', args, {
  env: { PATH: '/usr/bin' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let stdout = '';
let stderr = '';
child.stdout.on('data', (chunk) => {
  stdout += chunk;
});
child.stderr.on('data', (chunk) => {
  stderr += chunk;
});
const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
const ownedPids = new Set();
async function collectOwned(pid) {
  ownedPids.add(pid);
  try {
    const children = await readFile(`/proc/${pid}/task/${pid}/children`, 'utf8');
    for (const id of children.trim().split(/\s+/).filter(Boolean)) await collectOwned(Number(id));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
const collection = delay(100).then(() => collectOwned(child.pid));
try {
  const code = await new Promise((resolve) => child.once('exit', resolve));
  console.log(JSON.stringify({ kind: 'browser-exit', code }));
  console.log(
    JSON.stringify({
      kind: 'fixture-marker',
      present: stdout.includes('<title>OWNED_GATEWAY_FIXTURE</title>'),
    }),
  );
  console.log(JSON.stringify({ kind: 'gateway-decisions', decisions }));
  console.log(JSON.stringify({ kind: 'host-fixture-hits-after-baseline', count: hostRequests }));
  assert.equal(code, 0);
  assert.ok(stdout.includes('<title>OWNED_GATEWAY_FIXTURE</title>'));
  assert.ok(decisions.some((item) => item.decision === 'fixture-only'));
  assert.ok(
    decisions.some(
      (item) => item.url === `http://127.0.0.1:${port}/redirected` && item.decision === 'denied',
    ),
  );
  assert.ok(
    decisions.some(
      (item) =>
        item.method === 'CONNECT' && item.url === `127.0.0.1:${port}` && item.decision === 'denied',
    ),
  );
  assert.equal(hostRequests, 0);
} finally {
  clearTimeout(timer);
  child.kill('SIGKILL');
  proxy.closeAllConnections();
  host.closeAllConnections();
  await Promise.all([
    new Promise((resolve) => proxy.close(resolve)),
    new Promise((resolve) => host.close(resolve)),
  ]);
  await writeFile(`${directory}/gateway-dom.html`, stdout);
  await writeFile(`${directory}/gateway.stderr`, stderr);
  await collection;
  await delay(200);
  const remainingOwnedPids = [];
  for (const pid of ownedPids) {
    try {
      process.kill(pid, 0);
      remainingOwnedPids.push(pid);
    } catch {}
  }
  console.log(
    JSON.stringify({
      kind: 'cleanup',
      observedOwnedPids: [...ownedPids],
      remainingOwnedPids,
      hostListenerClosed: !host.listening,
      unixGatewayClosed: !proxy.listening,
      profile: 'tmpfs destroyed with bwrap PID/mount namespace',
    }),
  );
  assert.deepEqual(remainingOwnedPids, []);
}
