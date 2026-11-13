import dns from 'node:dns/promises';
import https from 'node:https';
import { registerHooks, syncBuiltinESMExports } from 'node:module';

const keyring = new URL('./nativeKeyring.ts', import.meta.url).href;
const providerUrl = process.env.MOCK_PROVIDER_URL;
if (!providerUrl) throw new Error('Channel provider simulator URL is missing');

registerHooks({
  resolve(specifier, context, next) {
    return specifier === '@napi-rs/keyring'
      ? { url: keyring, shortCircuit: true }
      : next(specifier, context);
  },
});

function rejectNetwork(): never {
  const message = 'Unsimulated external network access';
  process.stderr.write(`${message}\n`);
  throw new Error(message);
}

// Raw media transports must not bypass the local provider simulator.
https.request = rejectNetwork;
https.get = rejectNetwork;
dns.lookup = rejectNetwork;
syncBuiltinESMExports();

const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.origin === 'https://api.telegram.org')
    return nativeFetch(new URL(`/telegram${url.pathname}${url.search}`, providerUrl), options);
  if (url.origin === 'https://discord.com' && url.pathname.startsWith('/api/v10/'))
    return nativeFetch(
      new URL(`/discord${url.pathname.slice('/api/v10'.length)}${url.search}`, providerUrl),
      options,
    );
  throw new Error(`Unexpected external HTTP origin: ${url.origin}`);
};

const NativeWebSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends NativeWebSocket {
  constructor(address: string | URL, protocols?: string | Array<string>) {
    const url = new URL(address);
    if (url.protocol !== 'wss:' || !url.hostname.endsWith('.discord.gg'))
      throw new Error('Unexpected external WebSocket origin');
    const target = new URL('/gateway', providerUrl);
    target.protocol = 'ws:';
    super(target, protocols);
  }
};
