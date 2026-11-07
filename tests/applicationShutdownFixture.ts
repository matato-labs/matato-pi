import type { PiPort } from '../src/domain/sessions/index.ts';

/**
 * Creates a Pi port with controllable stop completion and failure.
 * @returns The port and controls for process lifecycle assertions.
 */
export function controlledShutdownPi() {
  const control = {
    starts: 0,
    stops: 0,
    live: new Set<string>(),
    failStop: false,
    stopGate: Promise.resolve(),
  };
  const pi: PiPort = {
    close: async () => {},
    discoverModels: async () => [],
    start: (options) => {
      control.starts++;
      control.live.add(options.session.id);

      return {
        request: async () => ({ type: 'response', success: true, data: {} }),
        respond: async () => {},
        setGeneration: () => {},
        stop: async () => {
          control.stops++;
          await control.stopGate;

          if (control.failStop) throw new Error('Fixture termination unconfirmed');

          control.live.delete(options.session.id);
          options.onExit('Stopped');
        },
      };
    },
  };

  return { pi, control };
}
