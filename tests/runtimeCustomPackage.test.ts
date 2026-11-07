import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import * as piProcess from '../src/pi/process.js';
import { applicationPaths } from '../src/server/paths.js';
import { createRuntime } from '../src/server/runtime.js';
import { createBridge } from '../src/server/security.js';
import { temporaryDirectory } from './storageFixtures.js';

type ProcessModule = typeof piProcess;

// Keep runtime composition and RPC real; replace only the external Pi executable.
vi.mock('../src/pi/process.js', async (importOriginal) => {
  const original = await importOriginal<ProcessModule>();

  return {
    ...original,
    PiProcess: class extends original.PiProcess {
      constructor(options: ConstructorParameters<typeof piProcess.PiProcess>[0]) {
        super({
          ...options,
          executable: process.execPath,
          args: [resolve('tests/piFixture.mjs'), ...options.args],
          environment: {
            ...options.environment,
            FIXTURE_ENV: join(options.cwd, 'capture.json'),
          },
        });
      }
    },
  };
});

afterEach(() => vi.unstubAllEnvs());

test.each([undefined, '0', '1'])(
  'runtime startup with MATATO_PI_DISABLE_CUSTOM_PACKAGE=%s keeps bundled tools',
  async (flag) => {
    vi.stubEnv('MATATO_PI_DISABLE_CUSTOM_PACKAGE', flag);
    const root = temporaryDirectory();
    const paths = applicationPaths({
      dataDirectory: join(root, 'data'),
      sessionDirectory: join(root, 'sessions'),
    });
    const brokenFile = join(paths.customPackage, 'extensions', 'broken.ts');
    const brokenContent = 'export default function( {';
    writeFileSync(brokenFile, brokenContent);
    const runtime = createRuntime({
      paths,
      bridge: createBridge(),
      baseUrl: () => 'http://127.0.0.1:4567',
      onError: (error) => {
        throw error;
      },
    });

    try {
      const agent = runtime.agents.create({ name: 'Recovery bot' });
      const session = await runtime.sessions.createForAgent(agent.id);
      expect((await runtime.sessions.command(session.id, { type: 'get_state' })).success).toBe(
        true,
      );
      const capture = JSON.parse(readFileSync(join(paths.workspace, 'capture.json'), 'utf8')) as {
        arguments: Array<string>;
      };
      const args = capture.arguments;
      const packages = args.flatMap((value, index) =>
        value === '--extension' ? [args[index + 1]] : [],
      );
      expect(packages).toEqual(flag === '1' ? [paths.tools] : [paths.tools, paths.customPackage]);
      const instructions = args[args.indexOf('--append-system-prompt') + 1]!;
      expect(instructions.includes(paths.customPackage)).toBe(flag !== '1');
      expect(instructions.includes('Create reusable skills and extensions')).toBe(flag !== '1');
      expect(instructions).toContain(paths.workspace);
      expect(readFileSync(brokenFile, 'utf8')).toBe(brokenContent);
    } finally {
      await runtime.close(Promise.resolve());
    }
  },
);
