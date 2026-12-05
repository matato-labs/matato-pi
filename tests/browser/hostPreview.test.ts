import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { expect, test } from 'vitest';

import { proxyPublicWeb } from '../../src/browser/companion/publicProxy.ts';

async function throughProxy(path: string, host: string, port: number): Promise<Buffer> {
  const client = connect(path);
  const name = Buffer.from(host);
  const greeting = Buffer.from([5, 1, 0]);
  const destination = Buffer.from([5, 1, 0, 3, name.length]);
  client.write(Buffer.concat([greeting, destination, name, Buffer.from([port >> 8, port & 255])]));
  return buffer(client);
}

function close(server: Server) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

test('only the granted preview name and port receive data from the private service', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'matato-preview-'));
  const preview = join(directory, 'fixture.sock');
  const proxy = join(directory, 'web.sock');
  const fixture = createServer((peer) => peer.end('synthetic preview'));
  let grant: string | undefined;
  const gateway = createServer((client) => proxyPublicWeb(client, grant));

  try {
    await Promise.all([
      once(fixture.listen(preview), 'listening'),
      once(gateway.listen(proxy), 'listening'),
    ]);
    const noRoute = Buffer.from([5, 0]); // Greeting accepted; connection then closed without a peer.
    expect(await throughProxy(proxy, 'preview.matato.invalid', 80)).toEqual(noRoute);

    grant = preview;
    const allowed = await throughProxy(proxy, 'PREVIEW.matato.invalid', 80);
    expect(allowed.subarray(12).toString()).toBe('synthetic preview');
    expect(await throughProxy(proxy, 'preview.matato.invalid', 443)).toEqual(noRoute);
    expect(await throughProxy(proxy, 'other.invalid', 80)).toEqual(noRoute);
  } finally {
    await Promise.all([close(gateway), close(fixture)]);
    await rm(directory, { recursive: true, force: true });
  }
});
