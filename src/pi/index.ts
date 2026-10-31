import { PiProcess } from './process.js';
import { safeChildEnvironment, type ChildEnvironment } from './environment.js';
import type { Model, PiPort, PiRuntime, RuntimeStart } from '../domain/sessions/index.js';
export { PiProcess } from './process.js';
export { JsonlFramer } from './framer.js';
export { safeChildEnvironment, redactDiagnostics } from './environment.js';
export type { ChildEnvironment } from './environment.js';

export type BridgePort = {
  issue(sessionId: string, agentId: number | null, generation: string): string;
  revoke(sessionId: string, generation?: string): void;
  updateGeneration(sessionId: string, generation: string): void;
};
export type PiOptions = {
  executable?: string;
  executableArgs?: Array<string>;
  workingDirectory: string;
  packageRoot?: string;
  environment?: ChildEnvironment;
  baseUrl?: () => string;
  bridge?: BridgePort;
  commandTimeoutMs?: number;
  shutdownGraceMs?: number;
};
function argumentsFor(options: PiOptions, start: RuntimeStart): Array<string> {
  const args = [
    ...(options.executableArgs ?? []),
    '--mode',
    'rpc',
    '--name',
    start.session.name,
    '--approve',
  ];
  if (options.packageRoot) args.push('--extension', options.packageRoot);
  if (start.model) args.push('--model', start.model);
  args.push('--thinking', start.thinkingLevel);
  if (start.identity) args.push('--append-system-prompt', start.identity);
  if (start.profile?.instructions)
    args.push(
      '--append-system-prompt',
      `Agent ${start.profile.name}:\n${start.profile.instructions}`,
    );
  if (start.session.session_file) args.push('--session', start.session.session_file);
  return args;
}
function startRuntime(options: PiOptions, start: RuntimeStart): PiRuntime {
  let generation = start.generation;
  let revoked = false;
  const baseUrl = options.baseUrl?.();
  if (options.bridge && !baseUrl) throw new Error('Pi bridge URL is not ready');
  const port = baseUrl ? new URL(baseUrl).port || '80' : undefined;
  const token = options.bridge?.issue(start.session.id, start.session.agent_id, generation);
  const environment = safeChildEnvironment(options.environment ?? process.env, {
    WEB_APP_URL: baseUrl,
    PORT: port,
    API_TOKEN: token,
    PI_BOT_BRIDGE_TOKEN: token,
    PI_BOT_SESSION_ID: start.session.id,
    PI_BOT_AGENT_ID: start.session.agent_id?.toString(),
    PI_BOT_GENERATION: generation,
  });
  const revoke = () => {
    if (!revoked) {
      revoked = true;
      options.bridge?.revoke(start.session.id, generation);
    }
  };
  let child: PiProcess;
  try {
    child = new PiProcess({
      executable: options.executable ?? 'pi',
      args: argumentsFor(options, start),
      cwd: options.workingDirectory,
      environment,
      timeoutMs: options.commandTimeoutMs,
      shutdownGraceMs: options.shutdownGraceMs,
      onEvent: start.onEvent,
      onFailure: (error) => {
        revoke();
        start.onFailure?.(error);
      },
      onExit: (error) => {
        revoke();
        start.onExit(error);
      },
    });
  } catch (error) {
    revoke();
    throw error;
  }
  return {
    request: (command) => child.request(command),
    respond: (response) => child.respond(response),
    stop: async () => {
      try {
        await child.stop();
      } finally {
        revoke();
      }
    },
    setGeneration: (next) => {
      options.bridge?.updateGeneration(start.session.id, next);
      generation = next;
    },
  };
}
export function createPi(options: PiOptions): PiPort {
  let discovery: PiProcess | undefined;
  let discovering: Promise<Array<Model>> | undefined;
  let cancel: (() => void) | undefined;
  let closed = false;
  let closing: Promise<void> | undefined;
  async function stopDiscovery() {
    const child = discovery;
    if (!child) return;
    await child.stop();
    if (discovery === child) discovery = undefined;
  }
  async function models(child: PiProcess) {
    const cancelled = new Promise<never>((resolve, reject) => {
      cancel = () => reject(new Error('Pi model discovery is closing'));
    });
    try {
      const response = await Promise.race([
        child.request({ type: 'get_available_models' }),
        cancelled,
      ]);
      if (!response.success || !response.data?.models)
        throw new Error(response.error ?? 'Could not load available models from Pi.');
      return response.data.models;
    } finally {
      cancel = undefined;
      await stopDiscovery();
    }
  }
  function discoverModels(): Promise<Array<Model>> {
    if (closed) return Promise.reject(new Error('Pi model discovery is closed'));
    if (discovering) return discovering;
    if (discovery)
      return Promise.reject(
        new Error('Previous Pi discovery termination is unconfirmed; close to retry cleanup'),
      );
    discovery = new PiProcess({
      executable: options.executable ?? 'pi',
      args: [...(options.executableArgs ?? []), '--mode', 'rpc', '--no-session'],
      cwd: options.workingDirectory,
      environment: safeChildEnvironment(options.environment ?? process.env),
      timeoutMs: options.commandTimeoutMs,
      shutdownGraceMs: options.shutdownGraceMs,
      onEvent: () => {},
      onExit: () => {},
    });
    return (discovering = models(discovery).finally(() => {
      discovering = undefined;
    }));
  }
  return {
    start: (start) => startRuntime(options, start),
    discoverModels,
    close() {
      closed = true;
      cancel?.();
      return (closing ??= stopDiscovery().catch((error) => {
        closing = undefined;
        throw error;
      }));
    },
  };
}
