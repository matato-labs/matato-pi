import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const script = fileURLToPath(import.meta.url);
const require = createRequire(import.meta.url);
const timeout = 8_000;
let failed = false;

function report(ok, boundary) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${boundary}`);
  if (!ok) failed = true;
}

function check(condition, boundary) {
  if (!condition) throw new Error(boundary);
}

function command(file, args, env, input) {
  return spawnSync(file, args, {
    env,
    input,
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024,
  });
}

function success(result, boundary) {
  const timedOut = result.error?.code === 'ETIMEDOUT';
  report(
    result.status === 0 && !result.error,
    `${boundary}${timedOut ? ' (TIMEOUT; killed)' : ''}`,
  );
  return result.status === 0 && !result.error;
}

function environment(root, token) {
  return {
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    HOME: join(root, 'home'),
    TMPDIR: join(root, 'tmp'),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_RUNTIME_DIR: join(root, 'runtime'),
    XDG_CONFIG_DIRS: join(root, 'configDirs'),
    XDG_DATA_DIRS: join(root, 'dataDirs'),
    DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${root}/missing-system-bus`,
    RUN_NATIVE_KEYRING_INTEGRATION: '1',
    PR73_ROOT: root,
    PR73_TOKEN: token,
  };
}

function validatePrivate() {
  const root = process.env.PR73_ROOT;
  check(/^\/tmp\/pr73-native-[A-Za-z0-9]+$/.test(root ?? ''), 'private root guard');
  for (const path of [
    root,
    ...Object.values(environment(root, '')).filter((v) => v.startsWith(`${root}/`)),
  ]) {
    if (path.includes('missing-system-bus')) continue;
    const stat = lstatSync(path);
    check(
      stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o700,
      'private directory ownership/mode guard',
    );
  }
  const marker = lstatSync(join(root, 'marker'));
  check(
    marker.isFile() && marker.uid === process.getuid() && (marker.mode & 0o777) === 0o600,
    'private marker guard',
  );
  check(
    readFileSync(join(root, 'marker'), 'utf8') === process.env.PR73_TOKEN,
    'private token guard',
  );
  check(
    readlinkSync(`/proc/${process.ppid}/exe`) === '/usr/bin/dbus-run-session',
    'private parent guard',
  );
  check(
    process.env.DBUS_SESSION_BUS_ADDRESS?.startsWith(`unix:path=${root}/bus`),
    'private bus guard',
  );
  for (const [key, value] of Object.entries(environment(root, process.env.PR73_TOKEN))) {
    check(process.env[key] === value, 'private environment guard');
  }
  check(
    !Object.keys(process.env).some((key) =>
      /^(DISPLAY|WAYLAND_DISPLAY|GNOME_KEYRING.*|SSH_AUTH_SOCK|NODE_OPTIONS|DBUS_STARTER.*)$/.test(
        key,
      ),
    ),
    'no inherited desktop or runtime hooks',
  );
  return root;
}

// Each invocation loads the actual native binding in a fresh, timeout-bounded Node process.
const nativeCode = `
const { createRequire } = require('node:module');
const load = createRequire(process.argv[1]);
let constructed = false;
try {
  if (load('@napi-rs/keyring/package.json').version !== '2.1.2') process.exit(12);
  const { Entry } = load('@napi-rs/keyring');
  const operation = process.argv[2];
  const first = 'SYNTHETIC line one\\nUnicode: 日本語 🔐 é\\nlast line\\n';
  const updated = 'SYNTHETIC updated\\nΕλληνικά 雪 🧪\\n';
  const entry = new Entry('pr73-native-integration', 'synthetic-account', { linux: { store: 'secret-service' } });
  constructed = true;
  let ok = false;
  switch (operation) {
    case 'write': entry.setPassword(first); ok = true; break;
    case 'read': ok = entry.getPassword() === first; break;
    case 'update': entry.setPassword(updated); ok = true; break;
    case 'readUpdated': ok = entry.getPassword() === updated; break;
    case 'delete': ok = entry.deleteCredential() === true; break;
    case 'absent': ok = entry.getPassword() === null && entry.deleteCredential() === false; break;
    case 'lockedRead': entry.getPassword(); break;
    case 'lockedWrite': entry.setPassword(first); break;
    case 'lockedDelete': entry.deleteCredential(); break;
    case 'unavailable': entry.getPassword(); break;
  }
  process.exit(ok ? 0 : 13);
} catch {
  const expected = process.argv[2] === 'unavailable' || (constructed && process.argv[2].startsWith('locked'));
  process.exit(expected ? 0 : 14);
}
`;

function native(operation, boundary, env = process.env) {
  return success(command(process.execPath, ['-e', nativeCode, script, operation], env), boundary);
}

async function stopDaemon(daemon) {
  if (!daemon || daemon.exitCode !== null || daemon.signalCode !== null) return;
  const exited = once(daemon, 'exit');
  daemon.kill('SIGTERM');
  const timer = setTimeout(() => {
    report(false, 'daemon graceful shutdown TIMEOUT (2s); killing daemon');
    daemon.kill('SIGKILL');
  }, 2_000);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

async function startDaemon(root) {
  const daemon = spawn(
    '/usr/bin/gnome-keyring-daemon',
    ['--foreground', '--unlock', '--components=secrets', `--control-directory=${root}/control`],
    { env: process.env, stdio: ['pipe', 'ignore', 'ignore'] },
  );
  daemon.on('error', () => {
    failed = true;
  });
  // Fixed synthetic collection password only; never a real login password.
  daemon.stdin.on('error', () => {});
  daemon.stdin.end('SYNTHETIC');
  for (let attempt = 0; attempt < 40; attempt++) {
    const result = command(
      '/usr/bin/gdbus',
      [
        'call',
        '--session',
        '--dest',
        'org.freedesktop.DBus',
        '--object-path',
        '/org/freedesktop/DBus',
        '--method',
        'org.freedesktop.DBus.NameHasOwner',
        'org.freedesktop.secrets',
      ],
      process.env,
    );
    if (result.status === 0 && result.stdout.includes('true')) return daemon;
    if (daemon.exitCode !== null || daemon.signalCode !== null) break;
    await delay(50);
  }
  await stopDaemon(daemon);
  throw new Error('private daemon startup/readiness');
}

async function privateMain() {
  const root = validatePrivate();
  let daemon;
  try {
    console.log(
      'Backend: @napi-rs/keyring 2.1.2 Entry; linux.store=secret-service; real gnome-keyring-daemon',
    );
    report(
      true,
      'private HOME/XDG mode 0700; explicit environment allowlist; bus activation disabled',
    );
    daemon = await startDaemon(root);
    native('write', 'fresh process 1 writes multiline Unicode');
    native('read', 'fresh process 2 reads exact original value');
    native('update', 'fresh process 3 updates value');
    native('readUpdated', 'fresh process 4 reads exact updated value');
    await stopDaemon(daemon);
    report(
      daemon.exitCode !== null || daemon.signalCode !== null,
      'first daemon terminated and reaped',
    );
    daemon = await startDaemon(root);
    native('readUpdated', 'daemon restart: same HOME/data, synthetic unlock, exact updated value');
    const locked = command(
      '/usr/bin/gdbus',
      [
        'call',
        '--session',
        '--dest',
        'org.freedesktop.secrets',
        '--object-path',
        '/org/freedesktop/secrets',
        '--method',
        'org.freedesktop.Secret.Service.Lock',
        "['/org/freedesktop/secrets/collection/login']",
      ],
      process.env,
    );
    if (success(locked, 'lock synthetic login collection without GUI')) {
      const state = command(
        '/usr/bin/gdbus',
        [
          'call',
          '--session',
          '--dest',
          'org.freedesktop.secrets',
          '--object-path',
          '/org/freedesktop/secrets/collection/login',
          '--method',
          'org.freedesktop.DBus.Properties.Get',
          'org.freedesktop.Secret.Collection',
          'Locked',
        ],
        process.env,
      );
      if (success(state, 'query collection locked state') && state.stdout.includes('true')) {
        report(true, 'collection Locked=true before native failure checks');
        native('lockedRead', 'locked getPassword throws (not null; no prompt agent)');
        native('lockedWrite', 'locked setPassword throws (no prompt agent)');
        native('lockedDelete', 'locked deleteCredential throws (not false; no prompt agent)');
      } else report(false, 'collection must be Locked=true');
    }
    await stopDaemon(daemon);
    daemon = await startDaemon(root);
    report(true, 'second daemon restart with synthetic stdin unlock after locked checks');
    native('readUpdated', 'locked operations preserved exact updated value after unlock');
    native('delete', 'fresh process deletes existing credential (true)');
    native('absent', 'fresh process confirms null read and false repeated delete');
    native('unavailable', 'unavailable private bus throws; no backend fallback', {
      ...process.env,
      DBUS_SESSION_BUS_ADDRESS: `unix:path=${root}/missing-bus`,
    });
  } finally {
    await stopDaemon(daemon);
    report(
      !daemon || daemon.exitCode !== null || daemon.signalCode !== null,
      'final synthetic daemon terminated and reaped',
    );
  }
}

function liveGroup(group) {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .some((pid) => {
      try {
        const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
        return fields[0] !== 'Z' && Number(fields[2]) === group;
      } catch {
        return false;
      }
    });
}

async function cleanupSession(session) {
  if (!session?.pid) return;
  try {
    process.kill(-session.pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
  for (let attempt = 0; attempt < 40 && liveGroup(session.pid); attempt++) await delay(50);
  report(
    !liveGroup(session.pid),
    'cleanup: no live private bus/daemon/native process in isolated group',
  );
}

async function outerMain() {
  if (process.env.RUN_NATIVE_KEYRING_INTEGRATION !== '1') {
    console.log(
      'SKIP opt in: RUN_NATIVE_KEYRING_INTEGRATION=1 node scripts/checkNativeSecrets.mjs',
    );
    return;
  }
  check(process.platform === 'linux' && process.getuid() !== 0, 'requires non-root Linux user');
  check(
    require('@napi-rs/keyring/package.json').version === '2.1.2',
    'requires @napi-rs/keyring exactly 2.1.2',
  );
  process.umask(0o077);
  const root = mkdtempSync('/tmp/pr73-native-');
  const token = randomBytes(32).toString('hex');
  let session;
  let timer;
  try {
    chmodSync(root, 0o700);
    const env = environment(root, token);
    for (const path of Object.values(env).filter((value) => value.startsWith(`${root}/`))) {
      mkdirSync(path, { mode: 0o700 });
    }
    mkdirSync(join(root, 'control'), { mode: 0o700 });
    writeFileSync(join(root, 'marker'), token, { mode: 0o600 });
    // No include or servicedir: no system or inherited activation agents, including GUI prompts.
    writeFileSync(
      join(root, 'bus.conf'),
      `<busconfig><type>session</type>
<listen>unix:path=${root}/bus</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*"/><allow receive_sender="*"/>
<allow own="*"/><allow user="${process.getuid()}"/></policy></busconfig>`,
      { mode: 0o600 },
    );
    console.log('Command: RUN_NATIVE_KEYRING_INTEGRATION=1 node scripts/checkNativeSecrets.mjs');
    session = spawn(
      '/usr/bin/dbus-run-session',
      [`--config-file=${root}/bus.conf`, '--', process.execPath, script, '--private'],
      { env, detached: true, stdio: ['ignore', 'inherit', 'ignore'] },
    );
    const interrupted = () => {
      failed = true;
      process.kill(-session.pid, 'SIGKILL');
    };
    process.once('SIGINT', interrupted);
    process.once('SIGTERM', interrupted);
    timer = setTimeout(() => {
      report(false, 'private session overall TIMEOUT (120s); killing process group');
      interrupted();
    }, 120_000);
    try {
      const [code] = await once(session, 'exit');
      report(code === 0, 'private integration session exit');
    } finally {
      process.removeListener('SIGINT', interrupted);
      process.removeListener('SIGTERM', interrupted);
    }
  } finally {
    clearTimeout(timer);
    await cleanupSession(session);
    rmSync(root, { recursive: true, force: true });
    report(
      !existsSync(root),
      'cleanup: temporary HOME, XDG directories, sockets, synthetic stores removed',
    );
  }
  console.log(
    'LIMIT: daemon restart uses same private bus; not a bus/session restart or reboot test.',
  );
  console.log(
    'LIMIT: locked failures are headless, with activation disabled; desktop prompt behavior not tested.',
  );
  console.log(
    'SAFETY: no real stores, inherited session bus, display, GUI, or activation agents used; no secret output.',
  );
}

try {
  if (process.argv.includes('--private')) await privateMain();
  else {
    check(process.argv.length === 2, 'unsupported arguments');
    await outerMain();
  }
} catch (error) {
  // Do not print exception messages, native output, or assertion diffs: they can contain secrets.
  const code = ['ENOENT', 'EEXIST', 'EACCES', 'EPERM'].includes(error.code)
    ? ` (${error.code})`
    : '';
  report(false, `integration setup or guarded execution failed${code} (details suppressed)`);
}
process.exitCode = failed ? 1 : 0;
