import dns from 'node:dns/promises';
import { appendFileSync, readFileSync } from 'node:fs';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

import type { LookupAddress, LookupOptions } from 'node:dns';
import type { IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import type { LookupFunction } from 'node:net';

const nativeRequest = https.request;

await import('../channels/preload.ts');

const endpoint = new URL(process.env.MOCK_MEDIA_URL!);
const ca = readFileSync(new URL('./caCert.pem', import.meta.url));
const hosts = new Set(['cdn.discordapp.com', 'media.discordapp.net', 'api.telegram.org']);

if (endpoint.protocol !== 'https:' || endpoint.hostname !== '127.0.0.1')
  throw new Error('Media fixture requires owned loopback TLS');

function rejectNetwork(): never {
  throw new Error('Unsimulated external media network access');
}

function dnsMode(): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = nativeRequest(
      new URL('/dns', endpoint),
      {
        ca,
        servername: 'media.fixture.test',
        rejectUnauthorized: true,
        agent: false,
        signal: AbortSignal.timeout(2000),
      },
      (response) => {
        const chunks: Array<Buffer> = [];

        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString()) as string));
        response.on('error', reject);
      },
    );

    request.on('error', reject);
    request.end();
  });
}

// External public DNS/address metadata is simulated; no real public route or provider certificate is tested.
async function mediaLookup(
  hostname: string,
  options?: number | LookupOptions,
): Promise<LookupAddress | Array<LookupAddress>> {
  if (!hosts.has(hostname)) return rejectNetwork();
  const mode = await dnsMode();
  const publicAddress = { address: '8.8.8.8', family: 4 };
  const privateAddress = { address: '127.0.0.1', family: 4 };

  const addresses =
    mode === 'private'
      ? [privateAddress]
      : mode === 'mixed'
        ? [publicAddress, privateAddress]
        : [publicAddress];

  return typeof options === 'object' && options.all ? addresses : addresses[0]!;
}

dns.lookup = mediaLookup as typeof dns.lookup;

function ownedPath(url: URL): boolean {
  return url.hostname === 'api.telegram.org'
    ? /^\/(?:bot123:test-token\/getFile|file\/bot123:test-token\/files\/\d+)$/.test(url.pathname)
    : /^\/attachments\/42\/\d+\/payload$/.test(url.pathname);
}

function localLookup(options: RequestOptions): LookupFunction {
  return (hostname, lookupOptions, callback) => {
    if (hostname !== options.servername || !options.lookup)
      return callback(new Error('Missing production media pin'), '');
    options.lookup(hostname, lookupOptions, (error, address, family) => {
      if (error || address !== '8.8.8.8' || family !== 4)
        return callback(error ?? new Error('Unexpected production media pin'), '');
      // Preserve production pin selection, then map only that owned connection onto loopback.
      callback(null, lookupOptions.all ? [{ address: '127.0.0.1', family: 4 }] : '127.0.0.1', 4);
    });
  };
}

function approvedUrl(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    !url.port &&
    !url.username &&
    !url.password &&
    !url.hash &&
    hosts.has(url.hostname) &&
    ownedPath(url)
  );
}

https.request = ((
  url: URL,
  options: RequestOptions,
  response: (value: IncomingMessage) => void,
) => {
  if (!(url instanceof URL) || !approvedUrl(url)) return rejectNetwork();
  appendFileSync(
    join(process.env.HOME!, 'mediaAttempts.jsonl'),
    `${JSON.stringify({ hostname: url.hostname })}\n`,
    { mode: 0o600 },
  );
  if (options.servername !== url.hostname || options.rejectUnauthorized !== true)
    throw new Error('Production media TLS verification must remain enabled');
  const outgoing = nativeRequest(
    url,
    {
      ...options,
      ca,
      servername: url.hostname,
      rejectUnauthorized: true,
      port: Number(endpoint.port),
      headers: { ...options.headers, host: url.host },
      lookup: localLookup(options),
    },
    response,
  );

  // Simulate only the owned TLS socket's external address, before production connect/pin checks.
  outgoing.on('socket', (socket) => {
    Object.defineProperty(socket, 'remoteAddress', {
      configurable: true,
      get: () => (url.searchParams.get('socket') === 'mismatch' ? '8.8.4.4' : '8.8.8.8'),
    });
  });
  return outgoing;
}) as typeof https.request;

syncBuiltinESMExports();
