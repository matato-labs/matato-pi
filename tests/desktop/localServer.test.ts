import { mkdtemp, mkdir, writeFile, readFile, lstat, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi, type TestContext } from 'vitest';

import { startLocalServer } from '../../src/desktop/localServer.ts';
import type { MountFolders } from '../../src/shared/desktop.ts';

const test = it.runIf(process.platform === 'linux');

async function dockerHost(ctx: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'matato-managed-'));
  ctx.onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  const folders = { data: join(root, 'Matato data'), pi: join(root, 'Pi profile') };
  const install = join(root, 'client');
  const userData = join(root, 'preferences');
  const compose = join(install, 'compose.yaml');
  await mkdir(install);
  const script = `#!${process.execPath}
const fs = require('node:fs');
const file = name => ${JSON.stringify(root)} + '/' + name;
const [command, ...args] = process.argv.slice(2);
if (command === 'context') console.log('unix:///var/run/docker.sock');
else if (command === 'info') console.log('linux/Arch Linux ' + (fs.existsSync(file('userns')) ? '["name=userns"]' : '[]'));
else if (command === 'ps' && args.includes('--no-trunc')) {
  const token = JSON.parse(fs.readFileSync(file('started'))).env.MATATO_START_TOKEN;
  if (args.includes('label=com.docker.compose.project=matato-pi') && args.includes('label=io.matato-pi.start-token=' + token)) {
    if (args.includes('label=io.matato-pi.managed=server-v1') && !fs.existsSync(file('partial'))) console.log('a'.repeat(64));
    if (args.includes('label=io.matato-pi.managed=browser-v1')) console.log(['b','c'].map(x=>x.repeat(64)).join('\\n'));
  }
} else if (command === 'ps') console.log(fs.existsSync(file('existing')) ? '0123456789ab' : '');
else if (command === 'stop') fs.appendFileSync(file('stopped'),args.join(' ')+'\\n');
else if (command === 'rm') {
  const stopped = fs.readFileSync(file('stopped'), 'utf8').trim().split(/\\s+/);
  if (!args.every(id => stopped.includes(id))) process.exit(1);
  fs.appendFileSync(file('removed'),args.join(' ')+'\\n');
  if (fs.existsSync(file('partial')) && args.join(' ') === ['b','c'].map(x=>x.repeat(64)).join(' ')) fs.unlinkSync(file('existing'));
} else if (command === 'container') console.log(fs.readFileSync(file('existing'), 'utf8'));
else if (command === 'compose') {
  fs.writeFileSync(file('started'), JSON.stringify({ args, env: process.env }));
  if(fs.existsSync(file('fail'))) {
    if (fs.existsSync(file('partial'))) fs.writeFileSync(file('existing'), '[]');
    process.exit(1);
  }
} else process.exit(1);\n`;
  await writeFile(join(root, 'docker'), script, { mode: 0o700 });
  vi.stubEnv('PATH', root);
  vi.stubEnv('DOCKER_CONTEXT', '');
  vi.stubEnv('DOCKER_HOST', '');
  vi.stubEnv('XDG_DATA_HOME', join(root, 'userApps'));
  const start = (selected: MountFolders = folders) =>
    startLocalServer(selected, {
      install,
      userData,
      compose,
      origin: 'http://127.0.0.1:4123',
      image: 'example/matato:v1',
    });
  const existing = (mounts: MountFolders) =>
    writeFile(
      join(root, 'existing'),
      JSON.stringify([
        {
          Config: {
            Labels: { 'com.docker.compose.service': 'server', 'io.matato-pi.managed': 'server-v1' },
          },
          HostConfig: { PortBindings: { '4123/tcp': [{ HostIp: '127.0.0.1', HostPort: '4123' }] } },
          Mounts: [mounts.data, mounts.pi, `${mounts.data}.lock`].map((path) => ({
            Type: 'bind',
            Source: path,
            Destination: path,
            RW: path !== `${mounts.data}.lock`,
          })),
        },
      ]),
    );
  const started = async () => JSON.parse(await readFile(join(root, 'started'), 'utf8'));
  return { root, folders, install, userData, compose, start, existing, started };
}

test('creates a stable project, then restarts its original container without applying a new image or configuration', async (ctx) => {
  const host = await dockerHost(ctx);
  await host.start();
  const file = `${host.folders.data}.lock`;
  expect(await readFile(file, 'utf8')).toBe('matato-pi:docker-profile-v1\n');
  expect((await lstat(file)).mode & 0o777).toBe(0o600);
  expect(await host.started()).toMatchObject({
    args: ['-p', 'matato-pi', '-f', host.compose, 'up', '-d', '--wait', '--wait-timeout', '90'],
    env: {
      DOCKER_HOST: 'unix:///var/run/docker.sock',
      MATATO_DATA_DIR: host.folders.data,
      MATATO_PI_DIR: host.folders.pi,
      MATATO_UID: String(process.getuid!()),
      MATATO_GID: String(process.getgid!()),
      MATATO_SERVER_IMAGE: 'example/matato:v1',
      PORT: '4123',
    },
  });
  await host.existing(host.folders);
  await host.start();
  expect((await host.started()).args).toEqual([
    '-p',
    'matato-pi',
    '-f',
    host.compose,
    'start',
    '--wait',
    '--wait-timeout',
    '90',
  ]);
});

test('does not cross an existing lock, adopt different project mounts, or prepare a profile for a remote or remapped daemon', async (ctx) => {
  const host = await dockerHost(ctx);
  const lock = `${host.folders.data}.lock`;
  vi.stubEnv('DOCKER_HOST', 'ssh://elsewhere');
  await expect(host.start()).rejects.toThrow(/local Unix socket/);
  vi.stubEnv('DOCKER_HOST', '');
  await writeFile(join(host.root, 'userns'), '');
  await expect(host.start()).rejects.toThrow(/namespace remapping/);
  expect(await lstat(host.folders.data).catch(() => null)).toBeNull();
  await rm(join(host.root, 'userns'));
  await mkdir(lock);
  await expect(host.start()).rejects.toThrow(/locked/);
  expect((await lstat(lock)).isDirectory()).toBe(true);
  await rm(lock, { recursive: true });
  await host.existing({ ...host.folders, pi: '/another/profile' });
  await expect(host.start()).rejects.toThrow(/different settings/);
  expect(await lstat(lock).catch(() => null)).toBeNull();
  expect(await host.started().catch(() => null)).toBeNull();
});

test('rejects writable mounts overlapping the trusted application, launcher or preferences through a symlink', async (ctx) => {
  const host = await dockerHost(ctx);
  const alias = join(host.root, 'alias');
  await symlink(host.install, alias);
  for (const data of [
    join(alias, 'resources'),
    host.userData,
    join(host.root, 'userApps', 'applications'),
  ]) {
    await expect(host.start({ ...host.folders, data })).rejects.toThrow(
      /installation, settings, and launcher/,
    );
    expect(await lstat(`${data}.lock`).catch(() => null)).toBeNull();
  }
  expect(await host.started().catch(() => null)).toBeNull();
});

test('removes only containers created by a failed start and can retry a partial project', async (ctx) => {
  const host = await dockerHost(ctx);
  const stopped = join(host.root, 'stopped');
  await writeFile(join(host.root, 'fail'), '');
  await expect(host.start()).rejects.toThrow(/did not confirm startup/);
  expect(await readFile(stopped, 'utf8')).toBe(
    `${'a'.repeat(64)}\n${'b'.repeat(64)} ${'c'.repeat(64)}\n`,
  );
  const removed = join(host.root, 'removed');
  expect(await readFile(removed, 'utf8')).toBe(await readFile(stopped, 'utf8'));
  await writeFile(join(host.root, 'partial'), '');
  await expect(host.start()).rejects.toThrow(/did not confirm startup/);
  await rm(join(host.root, 'fail'));
  await host.start();
  expect((await host.started()).args).toContain('up');

  await rm(stopped);
  await rm(removed);
  await rm(join(host.root, 'partial'));
  await writeFile(join(host.root, 'fail'), '');
  await host.existing(host.folders);
  await expect(host.start()).rejects.toThrow(/did not confirm startup/);
  expect(await lstat(stopped).catch(() => null)).toBeNull();
  expect(await lstat(removed).catch(() => null)).toBeNull();
});
