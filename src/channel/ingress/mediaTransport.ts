import { lookup } from 'node:dns/promises';

import { request } from 'node:https';

import type { RequestOptions } from 'node:https';

import type { ClientRequest, IncomingMessage } from 'node:http';

import { isIP } from 'node:net';

import { assertMediaActive, awaitMedia } from './mediaIngress.ts';

import { MediaError, mediaLimits } from './mediaTypes.ts';

import type { MediaResponse, MediaTransport } from './mediaTypes.ts';

interface MediaAddress {
  address: string;
  family: number;
}

type MediaJson = null | boolean | number | string | Array<MediaJson> | { [key: string]: MediaJson };

type TelegramFile = Awaited<ReturnType<MediaTransport['getTelegramFile']>>;

const privateV4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
];

const ipv4Number = (address: string) =>
  address.split('.').reduce((value, part) => (value << 8) | Number(part), 0);

function publicV6(address: string): boolean {
  const [first = '', second = '0'] = address.split(':');
  const a = parseInt(first, 16);
  const b = parseInt(second || '0', 16);

  // Only global unicast; exclude transition, benchmark and documentation ranges.
  return (
    a >= 0x2000 &&
    a <= 0x3fff &&
    a !== 0x2002 &&
    a !== 0x3fff &&
    !(a === 0x2001 && (b < 0x200 || b === 0xdb8))
  );
}

/**
 * Rejects private, reserved, transition and documentation IP address ranges.
 * @param address - Literal IPv4 or IPv6 address.
 * @returns Whether the address is accepted as public media transport unicast.
 */
export function publicMediaAddress(address: string): boolean {
  if (isIP(address) === 6) return publicV6(address);
  if (isIP(address) !== 4) return false;

  const value = ipv4Number(address);

  return !privateV4.some(([network, bits]) => {
    const mask = -1 << (32 - bits);

    return (value & mask) === (ipv4Number(network) & mask);
  });
}

function canonicalAddress(address: string): string {
  return isIP(address) === 6 ? new URL(`https://[${address}]/`).hostname : address;
}

function providerPath(url: URL): boolean {
  const discord =
    ['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname) &&
    /^\/attachments\/[^/]+\/[^/]+\/[^/]+$/.test(url.pathname);
  const telegram =
    url.hostname === 'api.telegram.org' &&
    /^\/(?:file\/)?bot[0-9]+:[A-Za-z0-9_-]+\/(?:getFile|(?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_.-]+)$/.test(
      url.pathname,
    );

  return discord || telegram;
}

function safeUrl(url: URL): void {
  const origins = [
    'https://cdn.discordapp.com',
    'https://media.discordapp.net',
    'https://api.telegram.org',
  ];

  if (
    !origins.includes(url.origin) ||
    url.username ||
    url.password ||
    url.hash ||
    !providerPath(url) ||
    /%(?:2e|2f|5c|00)/i.test(url.pathname) ||
    url.pathname.includes('..')
  ) {
    throw new MediaError('untrusted_media_url');
  }
}

function jsonObject(value: MediaJson | undefined): { [key: string]: MediaJson } {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new MediaError('invalid_provider_file');

  return value;
}

function telegramFile(data: Buffer): TelegramFile {
  let parsed: MediaJson;

  try {
    parsed = JSON.parse(data.toString('utf8')) as MediaJson;
  } catch {
    throw new MediaError('invalid_provider_file');
  }

  const body = jsonObject(parsed);

  if (body.ok !== true) throw new MediaError('invalid_provider_file');

  const file = jsonObject(body.result);

  if (
    typeof file.file_id !== 'string' ||
    typeof file.file_path !== 'string' ||
    (file.file_size !== undefined && typeof file.file_size !== 'number')
  ) {
    throw new MediaError('invalid_provider_file');
  }

  return {
    file_id: file.file_id,
    file_path: file.file_path,
    ...(file.file_size === undefined ? {} : { file_size: file.file_size }),
  };
}

function checkJsonResponse(response: MediaResponse): void {
  if (
    response.status !== 200 ||
    (response.contentEncoding && response.contentEncoding !== 'identity')
  ) {
    throw new MediaError('invalid_provider_file');
  }

  const size = response.contentLength ?? 0;

  if (!Number.isSafeInteger(size) || size < 0 || size > 32_768)
    throw new MediaError('invalid_provider_file');
}

export interface MediaTransportDependencies {
  /**
   * Reads a credential only for the specified connection generation.
   * @param connectionId - Owning connection ID.
   * @param connectionEpoch - Required generation; never substitute replacement credentials.
   * @returns Pinned credential, or null if unavailable or stale.
   */
  getToken(connectionId: number, connectionEpoch: number): Promise<string | null>;

  /**
   * Resolves provider DNS for address validation and socket pinning.
   * @param hostname - Validated provider hostname.
   * @returns All resolved addresses; mixed public and private results are rejected.
   */
  resolve?(hostname: string): Promise<Array<MediaAddress>>;

  /**
   * Creates an injectable HTTPS request while preserving address and TLS checks.
   * @param url - Validated provider URL.
   * @param options - Pinned address, TLS, timeout and cancellation settings.
   * @param response - Callback receiving the response stream.
   * @returns Writable HTTPS request.
   */
  request?(
    url: URL,
    options: RequestOptions,
    response: (incoming: IncomingMessage) => void,
  ): ClientRequest;
}

function createMediaConnection(dependencies: MediaTransportDependencies) {
  const resolve =
    dependencies.resolve ?? ((hostname) => lookup(hostname, { all: true, verbatim: true }));

  async function open(url: URL, signal: AbortSignal, body?: string): Promise<MediaResponse> {
    safeUrl(url);
    assertMediaActive(signal);

    const addresses = await awaitMedia(resolve(url.hostname), signal);

    assertMediaActive(signal);

    const pinned = addresses[0];

    if (
      !pinned ||
      addresses.some(
        (entry) => !publicMediaAddress(entry.address) || entry.family !== isIP(entry.address),
      )
    )
      throw new MediaError('untrusted_media_address');

    return new Promise<MediaResponse>((resolveResponse, reject) => {
      const fail = () => reject(new MediaError('download_failed'));
      const outgoing = (dependencies.request ?? request)(
        url,
        {
          method: body === undefined ? 'GET' : 'POST',
          agent: false,
          family: pinned.family,
          lookup: (hostname, options, callback) => {
            void hostname;
            void options;
            callback(null, pinned.address, pinned.family);
          },
          servername: url.hostname,
          rejectUnauthorized: true,
          headers: {
            'accept-encoding': 'identity',
            ...(body === undefined
              ? {}
              : {
                  'content-type': 'application/json',
                  'content-length': Buffer.byteLength(body),
                }),
          },
          signal,
        },
        (incoming) => {
          const address = incoming.socket.remoteAddress;

          if (
            !address ||
            !publicMediaAddress(address) ||
            canonicalAddress(address) !== canonicalAddress(pinned.address)
          ) {
            incoming.destroy();
            fail();

            return;
          }

          const length = incoming.headers['content-length'];
          const encoding = incoming.headers['content-encoding'];

          resolveResponse({
            status: incoming.statusCode ?? 0,
            body: incoming as AsyncIterable<Uint8Array>,
            ...(length === undefined
              ? {}
              : { contentLength: /^\d+$/.test(length) ? Number(length) : NaN }),
            ...(encoding === undefined ? {} : { contentEncoding: encoding }),
            close: () => incoming.destroy(),
          });
        },
      );

      outgoing.on('socket', (socket) => {
        socket.once('connect', () => {
          const address = socket.remoteAddress;

          if (
            !address ||
            !publicMediaAddress(address) ||
            canonicalAddress(address) !== canonicalAddress(pinned.address)
          ) {
            outgoing.destroy(new MediaError('untrusted_media_address'));
          }
        });
      });
      outgoing.on('error', fail);
      outgoing.setTimeout(mediaLimits.downloadMilliseconds, () =>
        outgoing.destroy(new MediaError('download_timeout')),
      );
      outgoing.end(body);
    });
  }

  return open;
}

/**
 * Creates credential-pinned HTTPS media I/O with strict origin and public-address checks.
 * @param dependencies - Epoch-pinned credential lookup and optional DNS and HTTPS adapters.
 * @returns Streaming download and bounded Telegram metadata operations.
 */
export function createMediaTransport(dependencies: MediaTransportDependencies): MediaTransport {
  const open = createMediaConnection(dependencies);

  async function token(
    connectionId: number,
    connectionEpoch: number,
    signal: AbortSignal,
  ): Promise<string> {
    const value = await awaitMedia(dependencies.getToken(connectionId, connectionEpoch), signal);

    assertMediaActive(signal);
    if (!value) throw new MediaError('forbidden_or_stale');

    return value;
  }

  function telegramUrl(credential: string, path: string): URL {
    if (!/^[0-9]+:[A-Za-z0-9_-]+$/.test(credential))
      throw new MediaError('invalid_provider_credential');

    return new URL(`https://api.telegram.org/${path.replace('{token}', credential)}`);
  }

  return {
    /**
     * Opens a validated provider download without redirects, retries or decompression.
     * @param options - Provider route, pinned generation and abort signal.
     * @returns Response stream that the caller must close.
     * @throws {Error} If authority, URL, address or transport validation fails.
     */
    async download(options) {
      const credential = await token(options.connectionId, options.connectionEpoch, options.signal);
      const url =
        options.provider === 'discord'
          ? new URL(options.url)
          : telegramUrl(credential, `file/bot{token}/${options.filePath}`);

      return open(url, options.signal);
    },
    /**
     * Reads bounded Telegram file metadata with the requested generation's credential.
     * @param connectionId - Owning connection ID.
     * @param fileId - Provider file identity.
     * @param signal - Cancellation signal.
     * @param connectionEpoch - Required connection generation.
     * @returns Parsed file identity and optional path and size for ingress validation.
     * @throws {Error} If authorization, transport or bounded JSON validation fails.
     */
    async getTelegramFile(connectionId, fileId, signal, connectionEpoch) {
      const credential = await token(connectionId, connectionEpoch, signal);
      const response = await open(
        telegramUrl(credential, 'bot{token}/getFile'),
        signal,
        JSON.stringify({ file_id: fileId }),
      );

      try {
        checkJsonResponse(response);

        const data = Buffer.allocUnsafe(32_768);
        let size = 0;

        for await (const chunk of response.body) {
          assertMediaActive(signal);
          if (size + chunk.byteLength > data.byteLength)
            throw new MediaError('invalid_provider_file');
          data.set(chunk, size);
          size += chunk.byteLength;
        }

        return telegramFile(data.subarray(0, size));
      } finally {
        response.close();
      }
    },
  };
}
