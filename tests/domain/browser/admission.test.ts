import { expect, test } from 'vitest';

import {
  BrowserAdmission,
  type BrowserController,
  type BrowserScope,
} from '../../../src/domain/browser/index.ts';

const scope: BrowserScope = {
  workspaceId: 'workspace',
  sessionId: 'session',
  generation: 'g1',
  browserId: 'b1',
};
const controller: BrowserController = { ...scope, controllerId: 'viewer1', targetId: 'tab1' };

function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test('take closes admission synchronously and grants only after active work drains', async () => {
  const admission = new BrowserAdmission(scope, async () => {});
  const operation = held<string>();
  const running = admission.run(scope, () => operation.promise);
  const taking = admission.take(controller);

  expect(admission.state).toBe('draining');
  await expect(admission.run(scope, async () => 'read')).rejects.toThrow(/paused/);
  expect(() => admission.assertController(controller)).toThrow(/paused/);
  await expect(admission.take({ ...controller, controllerId: 'viewer2' })).rejects.toThrow(
    /unavailable/,
  );

  operation.resolve('finished');
  expect(await running).toBe('finished');
  await taking;
  admission.assertController(controller);
  expect(admission.state).toBe('human');
});

test('disconnect releases input but only explicit return with a fresh snapshot opens admission', async () => {
  const order: Array<string> = [];
  const admission = new BrowserAdmission(scope, async () => {
    order.push('release');
  });
  await admission.take(controller);
  await admission.disconnect(controller);

  expect(admission.state).toBe('disconnected');
  expect(order).toEqual(['release']);
  await expect(admission.run(scope, async () => 'screenshot')).rejects.toThrow(/paused/);
  await expect(admission.take(controller)).rejects.toThrow(/unavailable/);
  const refresh = held<string>();
  const returning = admission.return(controller, async () => {
    order.push('snapshot');
    return refresh.promise;
  });
  await Promise.resolve();
  await Promise.resolve();
  await expect(admission.run(scope, async () => 'read')).rejects.toThrow(/paused/);
  expect(order).toEqual(['release', 'release', 'snapshot']);

  refresh.resolve('fresh snapshot');
  expect(await returning).toBe('fresh snapshot');
  expect(await admission.run(scope, async () => 'bot resumed')).toBe('bot resumed');
});

test('return waits for admitted human input and releases it before snapshot refresh', async () => {
  const order: Array<string> = [];
  const admission = new BrowserAdmission(scope, async () => {
    order.push('release');
  });
  await admission.take(controller);
  const pressed = held<void>();
  const input = admission.input(controller, async () => {
    await pressed.promise;
    order.push('input');
  });
  const returning = admission.return(controller, async () => {
    order.push('snapshot');
    return 'fresh';
  });

  await expect(admission.input(controller, async () => {})).rejects.toThrow(/paused/);
  expect(order).toEqual([]);
  pressed.resolve();
  await input;
  await returning;
  expect(order).toEqual(['input', 'release', 'snapshot']);
});

test('stale generation, browser, workspace, session, target and competing controllers cannot act', async () => {
  const admission = new BrowserAdmission(scope, async () => {});
  for (const key of ['workspaceId', 'sessionId', 'generation', 'browserId'] as const) {
    await expect(admission.run({ ...scope, [key]: 'stale' }, async () => 'leak')).rejects.toThrow(
      /scope/,
    );
    await expect(admission.take({ ...controller, [key]: 'stale' })).rejects.toThrow(/scope/);
  }
  await admission.take(controller);
  for (const key of ['controllerId', 'targetId', 'generation', 'browserId'] as const) {
    const stale = { ...controller, [key]: 'stale' };
    await expect(admission.input(stale, async () => {})).rejects.toThrow(/scope|target/);
    await expect(admission.return(stale, async () => 'snapshot')).rejects.toThrow(/scope|target/);
    await expect(admission.disconnect(stale)).rejects.toThrow(/scope|target/);
  }
  admission.assertController(controller);
});

test('uncertain bot work cannot grant control or be replayed', async () => {
  let executions = 0;
  const admission = new BrowserAdmission(scope, async () => {});
  const operation = held<void>();
  const running = admission.run(scope, async () => {
    executions++;
    await operation.promise;
  });
  const taking = admission.take(controller);
  operation.reject(new Error('mutation lost acknowledgement'));

  await expect(running).rejects.toThrow(/acknowledgement/);
  await expect(taking).rejects.toThrow(/interrupted/);
  expect(admission.state).toBe('uncertain');
  await expect(admission.return(controller, async () => 'snapshot')).rejects.toThrow(/unavailable/);
  await expect(
    admission.run(scope, async () => {
      executions++;
    }),
  ).rejects.toThrow(/paused/);
  expect(executions).toBe(1);
});

test.each(['release', 'snapshot'])(
  'a failed %s during return never resumes the bot',
  async (failure) => {
    const admission = new BrowserAdmission(scope, async () => {
      if (failure === 'release') throw new Error('release failed');
    });
    await admission.take(controller);
    await expect(
      admission.return(controller, async () => {
        throw new Error('snapshot failed');
      }),
    ).rejects.toThrow(/failed/);
    expect(admission.state).toBe('uncertain');
    await expect(admission.run(scope, async () => 'read')).rejects.toThrow(/paused/);
    await expect(admission.return(controller, async () => 'retry')).rejects.toThrow(/unavailable/);
  },
);

test('disconnect after uncertain human input still releases keys without clearing uncertainty', async () => {
  let released = false;
  const admission = new BrowserAdmission(scope, async () => {
    released = true;
  });
  await admission.take(controller);
  await expect(
    admission.input(controller, async () => {
      throw new Error('input acknowledgement lost');
    }),
  ).rejects.toThrow(/acknowledgement/);
  await admission.disconnect(controller);

  expect(released).toBe(true);
  expect(admission.state).toBe('uncertain');
  await expect(admission.return(controller, async () => 'snapshot')).rejects.toThrow(/unavailable/);
  await expect(admission.run(scope, async () => 'read')).rejects.toThrow(/paused/);
});

test('disconnect during snapshot refresh cannot reopen admission or replay input', async () => {
  let releases = 0;
  const started = held<void>();
  const snapshot = held<string>();
  const admission = new BrowserAdmission(scope, async () => {
    releases++;
  });
  await admission.take(controller);
  const returning = admission.return(controller, () => {
    started.resolve();
    return snapshot.promise;
  });
  await started.promise;
  const returned = expect(returning).rejects.toThrow(/interrupted/);
  const disconnecting = admission.disconnect(controller);
  expect(admission.state).toBe('disconnected');
  snapshot.resolve('stale snapshot');
  await returned;
  await disconnecting;

  expect(releases).toBe(2);
  await expect(admission.run(scope, async () => 'leak')).rejects.toThrow(/paused/);
  expect(await admission.return(controller, async () => 'new snapshot')).toBe('new snapshot');
});

test('revocation during draining or returning is permanent', async () => {
  for (const phase of ['draining', 'returning']) {
    const operation = held<string>();
    const admission = new BrowserAdmission(scope, async () => {});
    let interrupted: Promise<void>;
    if (phase === 'draining') {
      const running = admission.run(scope, () => operation.promise);
      interrupted = expect(admission.take(controller))
        .rejects.toThrow(/interrupted/)
        .then(() => {});
      void running;
    } else {
      await admission.take(controller);
      interrupted = expect(admission.return(controller, () => operation.promise))
        .rejects.toThrow(/interrupted/)
        .then(() => {});
    }
    const revoking = admission.revoke();
    expect(admission.state).toBe('revoked');
    operation.resolve('done');
    await interrupted;
    await revoking;
    await expect(admission.run(scope, async () => 'leak')).rejects.toThrow(/revoked/);
    await expect(admission.take(controller)).rejects.toThrow(/revoked/);
  }
});
