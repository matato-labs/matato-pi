import { Socket } from 'node:net';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  createMediaTransport,
  publicMediaAddress,
} from '../../../src/channel/ingress/mediaTransport.ts';
import { deferred } from './fixtures.ts';

beforeEach(() => {
  vi.spyOn(Socket.prototype, 'connect').mockImplementation(() => {
    throw new Error('network forbidden in media tests');
  });
});

afterEach(() => vi.restoreAllMocks());

const discord = (signal = new AbortController().signal) =>
  ({
    provider: 'discord',
    connectionId: 1,
    connectionEpoch: 1,
    url: 'https://cdn.discordapp.com/attachments/9/50/file',
    signal,
    redirect: 'error',
    retry: false,
    decompress: false,
  }) as const;

it.each([
  '127.0.0.1',
  '0.0.0.0',
  '10.1.1.1',
  '172.16.0.1',
  '172.31.255.255',
  '192.168.1.1',
  '169.254.169.254',
  '100.64.0.1',
  '100.127.255.255',
  '192.0.2.1',
  '198.18.0.1',
  '198.51.100.1',
  '203.0.113.1',
  '224.0.0.1',
  '255.255.255.255',
  'not an IP',
  '::1',
  '::',
  '::ffff:127.0.0.1',
  '::ffff:8.8.8.8',
  'fe80::1',
  'fc00::1',
  'ff00::1',
  '2001:db8::1',
  '2001::1',
  '2002:0808:0808::1',
  '3fff::1',
  '64:ff9b::a00:1',
])('rejects private/reserved DNS address %s', (address) => {
  expect(publicMediaAddress(address)).toBe(false);
});

it.each(['8.8.8.8', '1.1.1.1', '104.16.1.1', '2001:4860:4860::8888', '2606:4700:4700::1111'])(
  'permits global provider addresses %s',
  (address) => expect(publicMediaAddress(address)).toBe(true),
);

it('rejects a public hostname resolving to private or mixed addresses before opening HTTPS', async () => {
  const transport = createMediaTransport({
    getToken: async () => 'credential',
    resolve: async (hostname) => {
      expect(hostname).toBe('cdn.discordapp.com');

      return [
        { address: '8.8.8.8', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ];
    },
  });

  await expect(transport.download(discord())).rejects.toThrow('untrusted_media_address');
});

it('cancels a stalled DNS operation without opening a socket', async () => {
  const pending = deferred<Array<{ address: string; family: number }>>();
  const entered = deferred<void>();
  const transport = createMediaTransport({
    getToken: async () => 'credential',
    resolve: async () => {
      entered.resolve();

      return pending.promise;
    },
  });
  const controller = new AbortController();
  const result = transport.download(discord(controller.signal));

  await entered.promise;
  controller.abort();

  await expect(result).rejects.toThrow('preparation_interrupted');

  pending.resolve([{ address: '8.8.8.8', family: 4 }]);
});

it('rejects revoked credentials before DNS', async () => {
  const transport = createMediaTransport({
    getToken: async () => null,
    resolve: async () => {
      throw new Error('must not resolve');
    },
  });

  await expect(transport.download(discord())).rejects.toThrow('forbidden_or_stale');
});

it('refuses forged Telegram credentials and URLs before DNS', async () => {
  const transport = createMediaTransport({
    getToken: async () => '123:secret/../../',
    resolve: async () => {
      throw new Error('must not resolve');
    },
  });

  await expect(
    transport.getTelegramFile(1, 'opaque', new AbortController().signal, 1),
  ).rejects.toThrow('invalid_provider_credential');
  await expect(
    transport.download({ ...discord(), url: 'https://127.0.0.1/attachments/9/50/file' }),
  ).rejects.toThrow('untrusted_media_url');
});
