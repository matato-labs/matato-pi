import { once } from 'node:events';
import { request, type IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';

import { expect, test } from 'vitest';

import { startEgressGateway } from '../../src/browser/egress.ts';
import type { EgressAddress } from '../../src/browser/egressNetwork.ts';
import { startGateway } from '../../src/browser/egressServer.ts';
import {
  address,
  answers,
  dials,
  fixture,
  get,
  httpLine,
  ingressIp,
  lookups,
  network,
  originPort,
  publicIp,
  publicV6,
  rawRequest,
  requests,
  socketPath,
  start,
  useEgressFixture,
} from './egressFixture.ts';

useEgressFixture();

test('forwards one canonical HTTP request, strips credentials and hop/proxy headers, preserves body and site cookies', async () => {
  await start();

  const response = await rawRequest(
    'POST http://PUBLIC.fixture.invalid:80/form?q=ok HTTP/1.1\r\nHost: PUBLIC.fixture.invalid:80\r\nContent-Length: 7\r\nAuthorization: secret\r\nProxy-Authorization: secret\r\nProxy-Anything: secret\r\nForwarded: secret\r\nX-Forwarded-Host: secret\r\nConnection: keep-alive, X-Remove\r\nX-Remove: secret\r\nCookie: owned=ok\r\n\r\nabc=123',
  );

  expect(response).toContain('200 OK');
  expect(response).toContain('OWNED_PUBLIC_FIXTURE');
  expect(requests).toEqual([
    {
      path: '/form?q=ok',
      body: 'abc=123',
      headers: {
        host: 'public.fixture.invalid',
        'content-length': '7',
        cookie: 'owned=ok',
        connection: 'close',
      },
    },
  ]);
  expect(dials).toEqual([{ address: publicIp, family: 4, port: 80 }]);
});

test('preserves site Set-Cookie fields and safely handles header names present on Object.prototype', async () => {
  fixture.handler = (_request, response) => {
    response.setHeader('set-cookie', ['first=owned; HttpOnly', 'second=owned; SameSite=Lax']);
    response.end('cookies');
  };
  await start();

  const result = await get('http://public.fixture.invalid/', { constructor: 'owned-header' });

  expect(result.status).toBe(200);
  expect(result.headers['set-cookie']).toEqual([
    'first=owned; HttpOnly',
    'second=owned; SameSite=Lax',
  ]);
  expect(requests[0].headers.constructor).toBe('owned-header');
});

test('re-resolves on every request and connection; a rebound or mixed answer never reaches upstream', async () => {
  await start();
  expect((await get()).status).toBe(200);
  expect((await get()).status).toBe(200);
  answers.set('public.fixture.invalid', [address(publicIp), address('127.0.0.1')]);

  expect((await get()).status).toBe(403);
  answers.set('public.fixture.invalid', [address('169.254.169.254')]);
  expect((await get()).status).toBe(403);

  expect(lookups.filter((host) => host === 'public.fixture.invalid')).toHaveLength(4);
  expect(requests).toHaveLength(2);
  expect(dials).toHaveLength(2);
});

test('pins the validated numeric address even if the resolver changes immediately after returning', async () => {
  const resolve = network.resolve;
  network.resolve = async (hostname, signal) => {
    const result = await resolve(hostname, signal);
    if (hostname === 'public.fixture.invalid') answers.set(hostname, [address('127.0.0.1')]);
    return result;
  };
  await start();

  expect((await get()).status).toBe(200);
  expect((await get()).status).toBe(403);

  expect(dials).toEqual([{ address: publicIp, family: 4, port: 80 }]);
  expect(requests).toHaveLength(1);
});

const nonpublic = [
  '0.0.0.0',
  '0.1.2.3',
  '10.1.2.3',
  '100.64.0.1',
  '100.127.255.255',
  '127.0.0.1',
  '169.254.169.254',
  '169.254.170.2',
  '168.63.129.16',
  '192.80.8.124',
  '172.16.0.1',
  '172.31.255.255',
  '192.0.0.9',
  '192.0.2.1',
  '192.31.196.1',
  '192.52.193.1',
  '192.88.99.1',
  '192.168.1.1',
  '192.175.48.1',
  '198.18.0.1',
  '198.19.255.255',
  '198.51.100.1',
  '203.0.113.1',
  '224.0.0.1',
  '239.255.255.255',
  '240.0.0.1',
  '255.255.255.255',
  '::',
  '::1',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
  '::ffff:5db8:d822',
  '64:ff9b::7f00:1',
  '64:ff9b:1::1',
  '100::1',
  '2001::1',
  '2001:2::1',
  '2001:db8::1',
  '2002:7f00:1::',
  '3ffe::1',
  '3fff::1',
  'fc00::1',
  'fd00:ec2::254',
  'fe80::1',
  'fec0::1',
  'ff02::1',
  '4000::1',
];

test.each(nonpublic)(
  'rejects the whole DNS set containing nonpublic, mapped, metadata or reserved address %s',
  async (ip) => {
    answers.set('public.fixture.invalid', [address(publicIp), address(ip)]);
    await start();

    expect((await get()).status).toBe(403);

    expect(dials).toEqual([]);
    expect(requests).toEqual([]);
  },
);

test('supports public IPv6 and rejects a mixed-family private or equivalent host-interface answer', async () => {
  answers.set('public.fixture.invalid', [address(publicV6)]);
  await start();
  expect((await get()).body).toBe('OWNED_PUBLIC_FIXTURE');
  expect(dials[0]).toEqual({ address: publicV6, family: 6, port: 80 });

  fixture.interfaces.push('2606:4700:4700:0:0:0:0:1111');
  expect((await get()).status).toBe(403);
  fixture.interfaces = ['127.0.0.1'];
  answers.set('public.fixture.invalid', [address(publicV6), address('10.0.0.1')]);
  expect((await get()).status).toBe(403);

  expect(requests).toHaveLength(1);
  expect(dials).toHaveLength(1);
});

test('denies ingress hostname, resolved aliases, IP literals, changed ingress DNS and public host interfaces', async () => {
  await start();
  expect((await get('http://app.fixture.invalid/')).status).toBe(403);
  expect((await get(`http://${ingressIp}/`)).status).toBe(403);
  answers.set('public.fixture.invalid', [address(ingressIp)]);
  expect((await get()).status).toBe(403);
  answers.set('app.fixture.invalid', [address('8.8.8.8')]);
  answers.set('public.fixture.invalid', [address('8.8.8.8')]);
  expect((await get()).status).toBe(403);
  answers.set('app.fixture.invalid', [address('9.9.9.9')]);
  expect((await get()).status).toBe(403); // The earlier observed 8.8.8.8 ingress stays denied.
  answers.set('public.fixture.invalid', [address(publicIp)]);
  fixture.interfaces.push(publicIp);
  expect((await get()).status).toBe(403);

  expect(dials).toEqual([]);
  expect(requests).toEqual([]);
});

test('ingress address retention is bounded and fails closed instead of forgetting old addresses', async () => {
  await start();
  for (let index = 0; index < 257; index++) {
    const ip = `8.9.${Math.floor(index / 250)}.${(index % 250) + 1}`;
    answers.set('app.fixture.invalid', [address(ip)]);
    answers.set('public.fixture.invalid', [address(ip)]);
    expect((await get()).status).toBe(403);
  }
  answers.set('public.fixture.invalid', [address(publicIp)]);
  expect((await get()).status).toBe(403);
  expect(dials).toEqual([]);
  expect(requests).toEqual([]);
});

test('fails closed if required ingress config or its DNS is absent, including after startup', async () => {
  await expect(startGateway({ socketPath, deniedHosts: [] }, network)).rejects.toThrow('required');
  await expect(
    startGateway({ socketPath, deniedHosts: ['https://app.fixture.invalid'] }, network),
  ).rejects.toThrow();
  answers.delete('app.fixture.invalid');
  await expect(start()).rejects.toThrow('DNS');
  answers.set('app.fixture.invalid', [address(ingressIp)]);
  await start();
  answers.delete('app.fixture.invalid');

  expect((await get()).status).toBe(403);

  expect(dials).toEqual([]);
  expect(requests).toEqual([]);
});

test('fails closed on empty, malformed, oversized or failed DNS results', async () => {
  await start();
  const invalid: Array<Array<EgressAddress>> = [
    [],
    [{ address: publicIp, family: 6 }],
    Array<EgressAddress>(65).fill(address(publicIp)),
  ];
  for (const result of invalid) {
    answers.set('public.fixture.invalid', result);
    expect((await get()).status).toBe(403);
  }
  network.resolve = async () => {
    throw new Error('DNS unavailable');
  };

  expect((await get()).status).toBe(403);

  expect(dials).toEqual([]);
  expect(requests).toEqual([]);
});

test('redirects and separate image/fetch/navigation/WebSocket requests cannot reach an owned private endpoint', async () => {
  fixture.handler = (_request, response) => {
    response.writeHead(302, {
      location: 'http://127.0.0.1/private',
      'proxy-authenticate': 'secret',
    });
    response.end();
  };
  await start();

  const redirect = await get('http://public.fixture.invalid/redirect');
  expect(redirect.status).toBe(302);
  expect(redirect.headers['proxy-authenticate']).toBeUndefined();
  expect((await get(String(redirect.headers.location))).status).toBe(403);
  for (const path of ['/image', '/fetch', '/navigation'])
    expect((await get(`http://127.0.0.1${path}`)).status).toBe(403);
  expect(
    await rawRequest('CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1:443\r\n\r\n'),
  ).toContain('403');
  await rawRequest(
    'GET http://127.0.0.1/websocket HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
  );

  expect(requests.map(({ path }) => path)).toEqual(['/redirect']);
  expect(dials).toHaveLength(1);
});

const ambiguousRequests = [
  httpLine('https://public.fixture.invalid/'),
  httpLine('ftp://public.fixture.invalid/'),
  httpLine('ws://public.fixture.invalid/'),
  httpLine('/relative'),
  httpLine('//public.fixture.invalid/'),
  httpLine('http://user:pass@public.fixture.invalid/'),
  httpLine('http://@public.fixture.invalid/'),
  httpLine('http://public.fixture.invalid/#fragment'),
  httpLine('http://public.fixture.invalid\\@127.0.0.1/'),
  httpLine('http://public.fixture.invalid:81/'),
  httpLine('http://public.fixture.invalid:080/'),
  httpLine('http://public.fixture.invalid./'),
  httpLine('http://public%2efixture.invalid/'),
  httpLine('http://2130706433/'),
  httpLine('http://0177.0.0.1/'),
  httpLine('http://0x7f000001/'),
  httpLine('http://public.fixture.invalid/', 'other.fixture.invalid'),
  httpLine('http://public.fixture.invalid/', 'public.fixture.invalid:443'),
  'GET http://public.fixture.invalid/ HTTP/1.0\r\nHost: public.fixture.invalid\r\n\r\n',
  'GET http://public.fixture.invalid/ HTTP/1.1\r\n\r\n',
  'GET http://public.fixture.invalid/ HTTP/1.1\r\nHost: public.fixture.invalid\r\nHost: other.fixture.invalid\r\n\r\n',
  'POST http://public.fixture.invalid/ HTTP/1.1\r\nHost: public.fixture.invalid\r\nContent-Length: 0\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n',
  'POST http://public.fixture.invalid/ HTTP/1.1\r\nHost: public.fixture.invalid\r\nContent-Length: 0\r\nContent-Length: 3\r\n\r\nabc',
  'GET http://public.fixture.invalid/ HTTP/1.1\r\nHost: public.fixture.invalid\r\nConnection: Host\r\n\r\n',
  'POST http://public.fixture.invalid/ HTTP/1.1\r\nHost: public.fixture.invalid\r\nExpect: 100-continue\r\nContent-Length: 3\r\n\r\nabc',
  'GET http://public.fixture.invalid/ HTTP/1.1\r\nHost: public.fixture.invalid\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
  'CONNECT public.fixture.invalid HTTP/1.1\r\nHost: public.fixture.invalid\r\n\r\n',
  'CONNECT public.fixture.invalid:80 HTTP/1.1\r\nHost: public.fixture.invalid:80\r\n\r\n',
  'CONNECT public.fixture.invalid:0443 HTTP/1.1\r\nHost: public.fixture.invalid:0443\r\n\r\n',
  'CONNECT user@public.fixture.invalid:443 HTTP/1.1\r\nHost: public.fixture.invalid:443\r\n\r\n',
  'CONNECT public.fixture.invalid:443/path HTTP/1.1\r\nHost: public.fixture.invalid:443\r\n\r\n',
  'CONNECT public.fixture.invalid:443 HTTP/1.1\r\nHost: other.fixture.invalid:443\r\n\r\n',
  'CONNECT public.fixture.invalid:443 HTTP/1.1\r\nHost: public.fixture.invalid:443\r\nContent-Length: 0\r\n\r\n',
  'GET http://public.fixture.invalid/ HTTP/1.1\r\nHost: public.fixture.invalid\r\nX-Large: ' +
    'a'.repeat(17000) +
    '\r\n\r\n',
];

test.each(ambiguousRequests.map((value, index) => ({ value, index })))(
  'rejects ambiguous URL/framing, unsupported upgrade or invalid CONNECT $index',
  async ({ value }) => {
    await start();

    const response = await rawRequest(value);

    expect(response).not.toContain('200');
    expect(dials).toEqual([]);
    expect(requests).toEqual([]);
  },
);

test('never reuses HTTP connections or permits a pipelined alternate host tunnel', async () => {
  await start();

  await rawRequest(
    httpLine('http://public.fixture.invalid/first') +
      httpLine('http://app.fixture.invalid/second', 'app.fixture.invalid'),
  );
  expect((await get()).status).toBe(200);
  expect((await get()).status).toBe(200);

  expect(requests.every(({ path }) => path !== '/second')).toBe(true);
  expect(dials.every(({ address }) => address === publicIp)).toBe(true);
  expect(lookups.filter((host) => host === 'public.fixture.invalid').length).toBe(dials.length);
  expect(requests.slice(-2).map(({ headers }) => headers.connection)).toEqual(['close', 'close']);
});

test('streams a large response with backpressure instead of buffering it', async () => {
  const chunk = Buffer.alloc(65536, 0x61);
  const totalChunks = 1024;
  let produced = 0;
  let producer: Readable | undefined;
  fixture.handler = (_request, response) => {
    producer = Readable.from(
      (function* () {
        for (let index = 0; index < totalChunks; index++) {
          produced++;
          yield chunk;
        }
      })(),
    );
    producer.pipe(response);
  };
  await start();
  const outgoing = request({
    socketPath,
    path: 'http://public.fixture.invalid/stream',
    headers: { host: 'public.fixture.invalid' },
    agent: false,
  });
  outgoing.end();
  const [response] = (await once(outgoing, 'response')) as [IncomingMessage];
  response.pause();

  await expect.poll(() => producer?.isPaused()).toBe(true);
  expect(produced).toBeLessThan(totalChunks);
  let bytes = 0;
  response.on('data', (value: Buffer) => {
    bytes += value.length;
  });
  response.resume();
  await once(response, 'end');

  expect(bytes).toBe(65536 * totalChunks);
  expect(produced).toBe(totalChunks);
});

test('production API rejects real loopback endpoints with zero owned listener hits', async () => {
  // Numeric deny configuration avoids DNS and any external network access in this production-boundary check.
  fixture.gateway = await startEgressGateway({ socketPath, deniedHosts: ['127.0.0.1'] });

  expect((await get(`http://127.0.0.1:${originPort}/private`)).status).toBe(403);
  expect((await get('http://127.0.0.1/private')).status).toBe(403);
  expect(
    await rawRequest(
      `CONNECT 127.0.0.1:${originPort} HTTP/1.1\r\nHost: 127.0.0.1:${originPort}\r\n\r\n`,
    ),
  ).toContain('403');
  expect(await rawRequest('CONNECT [::1]:443 HTTP/1.1\r\nHost: [::1]:443\r\n\r\n')).toContain(
    '403',
  );

  expect(requests).toEqual([]);
});
