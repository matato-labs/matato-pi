import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const backend = vi.hoisted(() => ({
  start: vi.fn(async () => ({ url: 'http://fixture.invalid' })),
  close: vi.fn(async () => {}),
}));

vi.mock('../src/server/bootstrap.js', () => ({ createApplication: () => backend }));

const initialExitCode = process.exitCode;
const signals = new Map<NodeJS.Signals, Array<NodeJS.SignalsListener>>([
  ['SIGINT', process.listeners('SIGINT')],
  ['SIGTERM', process.listeners('SIGTERM')],
]);

function removeAddedListeners(signal: NodeJS.Signals, existing: Array<NodeJS.SignalsListener>) {
  for (const listener of process.listeners(signal))
    if (!existing.includes(listener)) process.removeListener(signal, listener);
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  backend.start.mockResolvedValue({ url: 'http://fixture.invalid' });
  backend.close.mockResolvedValue();
});

afterEach(() => {
  for (const [signal, existing] of signals) removeAddedListeners(signal, existing);

  process.exitCode = initialExitCode;
  vi.restoreAllMocks();
});

function signalHandler(signal: NodeJS.Signals) {
  return process.listeners(signal).find((listener) => !signals.get(signal)!.includes(listener))!;
}

it('signals are installed before startup and pending startup cleanup is awaited without announcing readiness', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  let ready = () => {};

  backend.start.mockImplementationOnce(() => {
    expect(signalHandler('SIGINT')).toBeTypeOf('function');
    expect(signalHandler('SIGTERM')).toBeTypeOf('function');

    return new Promise((resolve) => {
      ready = () => resolve({ url: 'http://fixture.invalid' });
    });
  });

  let stopped = () => {};

  backend.close.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      stopped = resolve;
    }),
  );
  await import('../src/server/main.js');
  signalHandler('SIGTERM')('SIGTERM');

  expect(backend.close).toHaveBeenCalledOnce();

  ready();
  await Promise.resolve();

  expect(info).not.toHaveBeenCalled();

  stopped();

  await expect.poll(() => process.exitCode).toBe(0);
});

it('failed startup cleanup is handled and remains explicitly retryable through installed signals', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

  backend.start.mockRejectedValueOnce(new Error('Fixture startup cleanup failed'));
  await import('../src/server/main.js');

  await expect.poll(() => errors.mock.calls.length).toBe(1);

  backend.close.mockRejectedValueOnce(new Error('Fixture cleanup still failed'));
  signalHandler('SIGINT')('SIGINT');

  await expect.poll(() => errors.mock.calls.length).toBe(2);
  expect(process.exitCode).toBe(1);

  signalHandler('SIGTERM')('SIGTERM');

  await expect.poll(() => process.exitCode).toBe(0);
});

it('server handles cleanup rejection without unhandled errors or forced exit and accepts another signal', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

  vi.spyOn(console, 'info').mockImplementation(() => {});

  const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('Must not exit');
  });

  backend.close.mockRejectedValueOnce(new Error('Sensitive fixture failure'));
  await import('../src/server/main.js');

  const interrupt = process
    .listeners('SIGINT')
    .find((listener) => !signals.get('SIGINT')!.includes(listener))!;
  const terminate = process
    .listeners('SIGTERM')
    .find((listener) => !signals.get('SIGTERM')!.includes(listener))!;

  interrupt('SIGINT');
  terminate('SIGTERM');

  await expect.poll(() => errors.mock.calls.length).toBe(1);
  expect(backend.close).toHaveBeenCalledOnce();
  expect(exit).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
  expect(errors.mock.calls[0]?.join(' ')).toContain('Shutdown unconfirmed');
  expect(errors.mock.calls[0]?.join(' ')).not.toContain('Sensitive');

  terminate('SIGTERM');

  await expect.poll(() => process.exitCode).toBe(0);
  expect(backend.close).toHaveBeenCalledTimes(2);
  expect(exit).not.toHaveBeenCalled();
});
