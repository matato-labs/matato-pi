import { AsyncLocalStorage } from 'node:async_hooks';

// These bindings apply only to the private bundle. Never modify Node globals.
export const transport = new AsyncLocalStorage();

function sendToProvider(input, init) {
  return transport.getStore()(input, init);
}

const discard = () => {};
const silent = { debug: discard, error: discard, info: discard, log: discard, warn: discard };

export { sendToProvider as fetch, silent as console, silent as 'globalThis.console' };
