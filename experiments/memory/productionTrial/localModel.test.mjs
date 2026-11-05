import assert from 'node:assert/strict';
import { mock } from 'node:test';
import test from 'node:test';

import { signalOwnedGroup } from './localModel.mjs';

test('cleanup signals the owned process group and tolerates an already-absent group', () => {
  const calls = [];
  const kill = mock.method(process, 'kill', (pid, signal) => { calls.push({ pid, signal }); return true; });
  try {
    signalOwnedGroup(12345, 'SIGTERM');
    signalOwnedGroup(12345, 'SIGKILL');
    signalOwnedGroup(undefined, 'SIGKILL');
    assert.deepEqual(calls, [{ pid: -12345, signal: 'SIGTERM' }, { pid: -12345, signal: 'SIGKILL' }]);
    kill.mock.mockImplementation(() => { throw Object.assign(new Error('absent'), { code: 'ESRCH' }); });
    assert.doesNotThrow(() => signalOwnedGroup(12345, 'SIGKILL'));
    kill.mock.mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); });
    assert.throws(() => signalOwnedGroup(12345, 'SIGKILL'), /denied/);
  } finally { kill.mock.restore(); }
});
