import { mkdtemp, mkdir, writeFile, readFile, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { startLocalServer } from '../../src/desktop/localServer.ts';

it.runIf(process.platform === 'linux')(
  'starts a stable local project without crossing a legacy lock or adopting a different profile',
  async (ctx) => {
    const root = await mkdtemp(join(tmpdir(), 'matato-managed-'));
    ctx.onTestFinished(async () => {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    });
    const log = join(root, 'started.json');
    const containers = join(root, 'existing');
    const docker = `#!${process.execPath}
const fs = require('node:fs');
const [command, ...args] = process.argv.slice(2);
if (command === 'context') console.log('unix:///var/run/docker.sock');
else if (command === 'info') console.log('linux/Arch Linux');
else if (command === 'ps') console.log(fs.existsSync(${JSON.stringify(containers)}) ? '0123456789ab' : '');
else if (command === 'container') console.log(fs.readFileSync(${JSON.stringify(containers)}, 'utf8'));
else if (command === 'compose') fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args, env: process.env }));
else process.exit(1);\n`;
    await writeFile(join(root, 'docker'), docker, { mode: 0o700 });
    vi.stubEnv('PATH', root);
    vi.stubEnv('DOCKER_CONTEXT', '');
    vi.stubEnv('DOCKER_HOST', 'ssh://other-machine');
    const folders = { data: join(root, 'Matato data'), pi: join(root, 'Pi profile') };
    const compose = join(root, 'compose.yaml');
    const start = () =>
      startLocalServer(folders, compose, 'http://127.0.0.1:4123', 'example/matato:v1');

    await expect(start()).rejects.toThrow(/local Unix socket/);
    expect(await lstat(folders.data).catch(() => null)).toBeNull();
    vi.stubEnv('DOCKER_HOST', '');
    await mkdir(`${folders.data}.lock`);
    await expect(start()).rejects.toThrow(/locked/);
    expect((await lstat(`${folders.data}.lock`)).isDirectory()).toBe(true);
    await rm(`${folders.data}.lock`, { recursive: true });
    await writeFile(
      containers,
      JSON.stringify([
        {
          Config: { Labels: { 'com.docker.compose.service': 'server' } },
          HostConfig: { PortBindings: {} },
          Mounts: [],
        },
      ]),
    );
    await expect(start()).rejects.toThrow(/different settings/);
    expect(await lstat(log).catch(() => null)).toBeNull();
    expect(await lstat(`${folders.data}.lock`).catch(() => null)).toBeNull();
    await rm(containers);

    await start();

    expect(await readFile(`${folders.data}.lock`, 'utf8')).toBe('matato-pi:docker-profile-v1\n');
    expect((await lstat(`${folders.data}.lock`)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(log, 'utf8'))).toMatchObject({
      args: ['-p', 'matato-pi', '-f', compose, 'up', '-d', '--wait'],
      env: {
        DOCKER_HOST: 'unix:///var/run/docker.sock',
        MATATO_DATA_DIR: folders.data,
        MATATO_PI_DIR: folders.pi,
        MATATO_UID: String(process.getuid!()),
        MATATO_GID: String(process.getgid!()),
        MATATO_SERVER_IMAGE: 'example/matato:v1',
        PORT: '4123',
      },
    });
  },
);
