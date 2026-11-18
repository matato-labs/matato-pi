import { connect } from 'node:net';

import { productionNetwork } from '../../../src/browser/egressNetwork.ts';

const port = Number(process.env.MATATO_TEST_BROWSER_FIXTURE_PORT);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
  throw new Error('Owned browser fixture port is required');

// Test-only external boundary. The production gateway has no transport override.
productionNetwork.resolve = async (host, signal) => {
  signal.throwIfAborted();
  if (host === '127.0.0.1') return [{ address: host, family: 4 }];
  if (host === 'browser.fixture.invalid') return [{ address: '93.184.216.34', family: 4 }];
  return [];
};
productionNetwork.connect = (address, destinationPort) => {
  if (address.address !== '93.184.216.34' || destinationPort !== 80)
    throw new Error('Unsimulated browser destination');
  return connect({ host: '127.0.0.1', port });
};
