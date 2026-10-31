import { ClientRequest, IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { Socket } from 'node:net';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createMediaTransport } from '../../../src/channel/ingress/mediaTransport.ts';
import type { MediaTransportDependencies } from '../../../src/channel/ingress/mediaTransport.ts';
import { deferred } from './fixtures.ts';

const sockets: Array<Socket> = [];

beforeEach(() => {
  vi.spyOn(Socket.prototype, 'connect').mockImplementation(() => {
    throw new Error('network forbidden in media tests');
  });
});

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();

  vi.restoreAllMocks();
});

function fakeHttps(body: string, address = '8.8.8.8', status = 200) {
  const captured: Array<{ url: string; options: RequestOptions; body: string | undefined }> = [];
  const request: NonNullable<MediaTransportDependencies['request']> = (input, options, receive) => {
    const socket = new Socket();

    sockets.push(socket);
    Object.defineProperty(socket, 'remoteAddress', { value: address });
    // A real ClientRequest wired to an unconnected in-memory socket: never DNS/TCP.
    const outgoing = new ClientRequest({ createConnection: () => socket });

    vi.spyOn(outgoing, 'end').mockImplementation((data?: string | Uint8Array) => {
      captured.push({ url: String(input), options, body: data?.toString() });
      queueMicrotask(() => {
        const incoming = new IncomingMessage(socket);

        incoming.statusCode = status;
        incoming.headers = { 'content-length': String(Buffer.byteLength(body)) };
        incoming.push(Buffer.from(body));
        incoming.push(null);
        receive(incoming);
      });

      return outgoing;
    });

    return outgoing;
  };

  return { captured, request };
}

function transport(request: NonNullable<MediaTransportDependencies['request']>) {
  return createMediaTransport({
    getToken: async () => '123:fakeToken',
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    request,
  });
}

it('pins HTTPS lookup to the public DNS result and keeps TLS verification/no proxy/no decompression', async () => {
  const fake = fakeHttps('document');
  const response = await transport(fake.request).download({
    provider: 'discord',
    connectionId: 1,
    connectionEpoch: 1,
    url: 'https://cdn.discordapp.com/attachments/9/50/file',
    redirect: 'error',
    retry: false,
    decompress: false,
    signal: new AbortController().signal,
  });

  expect(fake.captured[0]?.options).toMatchObject({
    agent: false,
    family: 4,
    servername: 'cdn.discordapp.com',
    rejectUnauthorized: true,
  });
  expect(fake.captured[0]?.options.headers).toMatchObject({ 'accept-encoding': 'identity' });
  expect(response.status).toBe(200);

  const addresses: Array<string> = [];

  fake.captured[0]!.options.lookup!('ignored', { all: false }, (error, address, family) => {
    expect(error).toBeNull();
    expect(family).toBe(4);

    if (typeof address === 'string') addresses.push(address);
  });

  expect(addresses).toEqual(['8.8.8.8']);

  response.close();
});

it('rejects a socket whose address differs from the DNS pin', async () => {
  const fake = fakeHttps('secret', '127.0.0.1');

  await expect(
    transport(fake.request).download({
      provider: 'discord',
      connectionId: 1,
      connectionEpoch: 1,
      url: 'https://cdn.discordapp.com/attachments/9/50/file',
      redirect: 'error',
      retry: false,
      decompress: false,
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow('download_failed');
});

it('fetches bounded getFile JSON over verified Telegram HTTPS and closes responses', async () => {
  const fake = fakeHttps(
    JSON.stringify({
      ok: true,
      result: { file_id: 'opaque', file_path: 'docs/file.pdf', file_size: 5 },
    }),
  );

  await expect(
    transport(fake.request).getTelegramFile(1, 'opaque', new AbortController().signal, 1),
  ).resolves.toEqual({
    file_id: 'opaque',
    file_path: 'docs/file.pdf',
    file_size: 5,
  });
  expect(fake.captured[0]?.url).toBe('https://api.telegram.org/bot123:fakeToken/getFile');
  expect(fake.captured[0]?.body).toBe('{"file_id":"opaque"}');
  expect(fake.captured[0]?.options.method).toBe('POST');
});

it.each([
  '<html>error',
  JSON.stringify({ ok: false }),
  JSON.stringify({ ok: true, result: { file_id: 12 } }),
  'x'.repeat(32_769),
])('rejects invalid/oversized Telegram JSON without persisting provider errors', async (body) => {
  const fake = fakeHttps(body);

  await expect(
    transport(fake.request).getTelegramFile(1, 'opaque', new AbortController().signal, 1),
  ).rejects.toThrow('invalid_provider_file');
});

it('does not follow a redirect', async () => {
  const fake = fakeHttps('', '8.8.8.8', 302);

  await expect(
    transport(fake.request).getTelegramFile(1, 'opaque', new AbortController().signal, 1),
  ).rejects.toThrow('invalid_provider_file');
  expect(fake.captured).toHaveLength(1);
});

it('forwards cancellation to the HTTPS socket', async () => {
  const ready = deferred<ClientRequest>();
  const request: NonNullable<MediaTransportDependencies['request']> = (url, options) => {
    void url;

    const socket = new Socket();

    sockets.push(socket);

    const outgoing = new ClientRequest({ signal: options.signal, createConnection: () => socket });

    vi.spyOn(outgoing, 'end').mockImplementation(() => outgoing);
    ready.resolve(outgoing);

    return outgoing;
  };
  const controller = new AbortController();
  const result = transport(request).getTelegramFile(1, 'opaque', controller.signal, 1);
  const failure = expect(result).rejects.toThrow('download_failed');
  const outgoing = await ready.promise;

  controller.abort();
  await failure;

  expect(outgoing.destroyed).toBe(true);
});
