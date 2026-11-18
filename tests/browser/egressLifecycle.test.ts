import { once } from 'node:events';
import { chmod, lstat, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { connect, Socket } from 'node:net';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { startGateway } from '../../src/browser/egressServer.ts';
import {
  address,
  deniedHosts,
  dials,
  directory,
  fixture,
  get,
  httpLine,
  network,
  publicIp,
  rawRequest,
  requests,
  socketPath,
  sockets,
  start,
  useEgressFixture,
} from './egressFixture.ts';

useEgressFixture();

test('bounds clients and partial headers and cleans the owned socket on idempotent close', async () => {
  await start({ maxClients: 1, headerTimeoutMs: 150 });
  expect((await lstat(directory)).mode & 0o777).toBe(0o700);
  expect((await lstat(socketPath)).mode & 0o777).toBe(0o600);
  const held = connect(socketPath);
  await once(held, 'connect');
  held.write('GET ');
  const closed = once(held, 'close');

  expect(await rawRequest(httpLine('http://public.fixture.invalid/'))).toBe('');
  await closed;
  expect(dials).toEqual([]);
  await fixture.gateway!.close();
  await fixture.gateway!.close();

  await expect(lstat(socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('DNS deadline cancels held lookups; late answers cannot dial', async () => {
  let release = () => {};
  let aborted = false;
  const resolve = network.resolve;
  network.resolve = async (host, signal) => {
    if (host !== 'public.fixture.invalid') return resolve(host, signal);
    signal.addEventListener(
      'abort',
      () => {
        aborted = true;
      },
      { once: true },
    );
    await new Promise<void>((done) => {
      release = done;
    });
    return [address(publicIp)];
  };
  await start({ dnsTimeoutMs: 50 });

  expect((await get()).status).toBe(403);
  expect(aborted).toBe(true);
  release();
  await fixture.gateway!.close();

  expect(dials).toEqual([]);
  expect(requests).toEqual([]);
});

test('close cancels active DNS, prevents late connects and leaves no gateway socket', async () => {
  let entered = () => {};
  let release = () => {};
  let aborted = false;
  const resolving = new Promise<void>((done) => {
    entered = done;
  });
  const resolve = network.resolve;
  network.resolve = async (hostname, signal) => {
    if (hostname !== 'public.fixture.invalid') return resolve(hostname, signal);
    signal.addEventListener(
      'abort',
      () => {
        aborted = true;
      },
      { once: true },
    );
    entered();
    await new Promise<void>((done) => {
      release = done;
    });
    return [address(publicIp)];
  };
  await start();
  const pending = rawRequest(httpLine('http://public.fixture.invalid/'));
  await resolving;

  await fixture.gateway!.close();
  expect(await pending).toBe('');
  expect(aborted).toBe(true);
  release();

  expect(dials).toEqual([]);
  expect(requests).toEqual([]);
  await expect(lstat(socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('startup DNS timeout fails closed without creating a socket', async () => {
  network.resolve = (_host, signal) =>
    new Promise((_accept, reject) => {
      signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    });

  await expect(start({ dnsTimeoutMs: 40 })).rejects.toThrow();

  await expect(lstat(socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(dials).toEqual([]);
});

test('upstream header and idle deadlines close held connections', async () => {
  fixture.handler = () => {};
  await start({ headerTimeoutMs: 60, idleTimeoutMs: 120 });

  const result = await rawRequest(httpLine('http://public.fixture.invalid/held'));

  expect(result).toBe('');
  await expect.poll(() => sockets.size).toBe(0);
  expect(requests).toHaveLength(1);
});

test('lifetime deadline destroys an active CONNECT transport', async () => {
  await start({ lifetimeMs: 150 });
  const client = connect(socketPath);
  await once(client, 'connect');
  client.write(
    'CONNECT public.fixture.invalid:443 HTTP/1.1\r\nHost: public.fixture.invalid:443\r\n\r\n',
  );
  const [reply] = (await once(client, 'data')) as [Buffer];
  expect(reply.toString()).toContain('200 Connection Established');

  await once(client, 'close');
  await expect.poll(() => sockets.size).toBe(0);

  expect(dials).toEqual([{ address: publicIp, family: 4, port: 443 }]);
});

test('connect timeout closes a stuck numeric dial without sending an upstream request', async () => {
  let pending: Socket | undefined;
  network.connect = () => {
    pending = new Socket();
    return pending;
  };
  await start({ connectTimeoutMs: 50 });

  await rawRequest(httpLine('http://public.fixture.invalid/'));

  expect(pending?.destroyed).toBe(true);
  expect(requests).toEqual([]);
});

test('idle timeout closes a completed CONNECT admission with no traffic', async () => {
  await start({ idleTimeoutMs: 60 });
  const client = connect(socketPath);
  await once(client, 'connect');
  client.write(
    'CONNECT public.fixture.invalid:443 HTTP/1.1\r\nHost: public.fixture.invalid:443\r\n\r\n',
  );
  const [reply] = (await once(client, 'data')) as [Buffer];
  expect(reply.toString()).toContain('200 Connection Established');

  await once(client, 'close');

  await expect.poll(() => sockets.size).toBe(0);
  expect(requests).toEqual([]);
});

test('close revokes active tunnels and removes the socket', async () => {
  await start();
  const client = connect(socketPath);
  await once(client, 'connect');
  client.write(
    'CONNECT public.fixture.invalid:443 HTTP/1.1\r\nHost: public.fixture.invalid:443\r\n\r\n',
  );
  await once(client, 'data');
  const closed = once(client, 'close');

  await fixture.gateway!.close();
  await closed;

  await expect.poll(() => sockets.size).toBe(0);
  await expect(lstat(socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(requests).toEqual([]);
});

test('client disconnect cancels DNS and prevents a late numeric dial', async () => {
  let release = () => {};
  let entered = () => {};
  let aborted = false;
  const resolving = new Promise<void>((done) => {
    entered = done;
  });
  const resolve = network.resolve;
  network.resolve = async (host, signal) => {
    if (host !== 'public.fixture.invalid') return resolve(host, signal);
    signal.addEventListener(
      'abort',
      () => {
        aborted = true;
      },
      { once: true },
    );
    entered();
    await new Promise<void>((done) => {
      release = done;
    });
    return [address(publicIp)];
  };
  await start();
  const client = connect(socketPath);
  await once(client, 'connect');
  client.write(httpLine('http://public.fixture.invalid/'));
  await resolving;

  client.destroy();
  await expect.poll(() => aborted).toBe(true);
  release();
  await fixture.gateway!.close();

  expect(dials).toEqual([]);
  expect(requests).toEqual([]);
});

test('refuses unsafe parents, symlinks, existing files and invalid bounds without modifying them', async () => {
  await chmod(directory, 0o755);
  await expect(start()).rejects.toThrow('mode-700');
  await chmod(directory, 0o700);
  await writeFile(socketPath, 'DO_NOT_REMOVE');
  await expect(start()).rejects.toThrow('exists');
  expect(await readFile(socketPath, 'utf8')).toBe('DO_NOT_REMOVE');
  await rm(socketPath);
  const child = join(directory, 'child');
  await mkdir(child, { mode: 0o700 });
  await symlink(child, join(directory, 'link'));
  await expect(
    startGateway({ socketPath: join(directory, 'link', 'socket'), deniedHosts }, network),
  ).rejects.toThrow('real owned');
  await expect(start({ maxClients: 100000 })).rejects.toThrow('limit');

  expect(dials).toEqual([]);
});
