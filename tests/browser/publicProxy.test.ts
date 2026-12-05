import { once } from 'node:events';
import { createServer, Socket, type AddressInfo, type Server } from 'node:net';
import { expect, test, vi } from 'vitest';
import { proxyPublicWeb } from '../../src/browser/companion/publicProxy.ts';

type Net = typeof import('node:net');

const fixture = vi.hoisted(() => ({ port: 0, dialed: Array<string>() }));
vi.mock('node:dns/promises', () => ({
  lookup: async (name: string) =>
    name === 'public.invalid'
      ? [{ address: '93.184.215.14', family: 4 }]
      : [
          { address: '93.184.215.14', family: 4 },
          { address: '127.0.0.1', family: 4 },
        ],
}));
vi.mock('node:net', async (original) => {
  const net = await original<Net>();
  return {
    ...net,
    connect: (options: { host: string; port: number }) => {
      fixture.dialed.push(options.host + ':' + options.port);
      return net.connect(fixture.port, '127.0.0.1');
    },
  };
});

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

async function request(gateway: number, name: string, port: number): Promise<Socket> {
  const client = new Socket();
  client.connect(gateway, '127.0.0.1');
  client.write(Buffer.from([5, 1, 0]));
  const [greeting] = await once(client, 'data');
  expect(greeting).toEqual(Buffer.from([5, 0]));
  client.write(
    Buffer.concat([
      Buffer.from([5, 1, 0, 3, name.length]),
      Buffer.from(name),
      Buffer.from([port >> 8, port & 255]),
    ]),
  );
  return client;
}

test('the browser gateway pins the public address and never opens a tunnel for mixed DNS answers or non-web ports', async () => {
  const origin = createServer((socket) => socket.end('Public fixture'));
  fixture.port = await listen(origin);
  const gateway = createServer(proxyPublicWeb);
  const port = await listen(gateway);
  try {
    const allowed = await request(port, 'public.invalid', 443);
    const chunks: Array<Buffer> = [];
    allowed.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    await once(allowed, 'end');
    expect(Buffer.concat(chunks).subarray(10).toString()).toBe('Public fixture');

    const mixed = await request(port, 'mixed.invalid', 80);
    await once(mixed, 'close');
    const wrongPort = await request(port, 'public.invalid', 1234);
    await once(wrongPort, 'close');
    expect(fixture.dialed).toEqual(['93.184.215.14:443']);
  } finally {
    gateway.close();
    origin.close();
  }
});
