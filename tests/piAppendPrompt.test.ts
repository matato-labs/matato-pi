import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test } from 'vitest';

import { createPi, type PiOptions } from '../src/pi/index.ts';
import type { RuntimeStart } from '../src/domain/sessions/types.ts';

function runtimeStart(): RuntimeStart {
  return {
    session: {
      id: 'prompt-test',
      name: 'Prompt test',
      agent_id: 1,
      session_file: null,
      pi_session_id: null,
      source: 'test',
      status: 'idle',
      pinned_at: null,
      archived_at: null,
      last_activity_at: null,
      created_at: '',
      updated_at: '',
    },
    profile: null,
    model: null,
    thinkingLevel: 'off',
    generation: 'test',
    onEvent: () => {},
    onExit: () => {},
  };
}

const cases = [
  {
    name: 'memory with cwd precedence',
    directory: 'absolute',
    project: true,
    agent: true,
    additions: 'memory',
  },
  {
    name: 'identity with agent fallback',
    directory: 'absolute',
    project: false,
    agent: true,
    additions: 'identity',
  },
  {
    name: 'profile with default child HOME',
    directory: 'default',
    project: false,
    agent: true,
    additions: 'profile',
  },
  {
    name: 'all additions with relative agent dir',
    directory: 'relative',
    project: false,
    agent: true,
    additions: 'all',
  },
  {
    name: 'all additions with tilde agent dir',
    directory: 'tilde',
    project: false,
    agent: true,
    additions: 'all',
  },
  {
    name: 'all additions with file URL agent dir',
    directory: 'fileUrl',
    project: false,
    agent: true,
    additions: 'all',
  },
  {
    name: 'explicit append source still replaces discovery',
    directory: 'absolute',
    project: true,
    agent: true,
    additions: 'all',
    explicit: true,
  },
  {
    name: 'all additions without discovered file',
    directory: 'absolute',
    project: false,
    agent: false,
    additions: 'all',
  },
  {
    name: 'host context alone preserves discovery',
    directory: 'absolute',
    project: true,
    agent: true,
    additions: 'none',
  },
  {
    name: 'empty cwd file still overrides agent file',
    directory: 'absolute',
    project: true,
    agent: true,
    additions: 'all',
    empty: true,
  },
];

type Scenario = (typeof cases)[number];

type Fixture = {
  root: string;
  cwd: string;
  home: string;
  agentDir: string;
  capturePath: string;
  extension: string;
};

function includesAddition(scenario: Scenario, addition: string): boolean {
  return scenario.additions === addition || scenario.additions === 'all';
}

function assertDiscoveredPrompt(prompt: string, scenario: Scenario) {
  const { project, agent, empty, explicit } = scenario;

  expect(prompt.includes('PROJECT_APPEND_MARKER')).toBe(project && !empty && !explicit);
  expect(prompt.includes('AGENT_APPEND_MARKER')).toBe(!project && agent && !explicit);
  expect(prompt.includes('EXPLICIT_APPEND_MARKER')).toBe(Boolean(explicit));
}

function assertCapture(fixture: Fixture, realPi: boolean, scenario: Scenario) {
  const content = readFileSync(fixture.capturePath, 'utf8');

  if (!realPi) {
    const capture = JSON.parse(content) as { arguments: Array<string> };
    const discovered = scenario.project
      ? join(fixture.cwd, '.pi', 'APPEND_SYSTEM.md')
      : join(fixture.agentDir, 'APPEND_SYSTEM.md');

    expect(capture.arguments.includes(discovered)).toBe(
      !scenario.explicit && (scenario.project || scenario.agent),
    );
    return;
  }

  const prompt = JSON.parse(content) as string;

  assertDiscoveredPrompt(prompt, scenario);
  expect(prompt.includes('Use the memory skill')).toBe(includesAddition(scenario, 'memory'));
  expect(prompt.includes('IDENTITY_MARKER')).toBe(includesAddition(scenario, 'identity'));
  expect(prompt.includes('Agent Test profile:\nPROFILE_MARKER')).toBe(
    includesAddition(scenario, 'profile'),
  );
}

function createFixture(scenario: Scenario): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'piAppendPrompt'));
  const cwd = join(root, 'workspace');
  const home = join(root, 'home');
  const agentDir =
    scenario.directory === 'default' ? join(home, '.pi', 'agent') : join(home, 'customAgent');
  const capturePath = join(root, 'capture.json');
  const extension = join(root, 'capture.ts');

  mkdirSync(join(cwd, '.pi'), { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  if (scenario.project)
    writeFileSync(
      join(cwd, '.pi', 'APPEND_SYSTEM.md'),
      scenario.empty ? '' : '\uFEFFPROJECT_APPEND_MARKER',
    );
  if (scenario.agent) writeFileSync(join(agentDir, 'APPEND_SYSTEM.md'), 'AGENT_APPEND_MARKER');
  writeFileSync(
    extension,
    `
        import { writeFileSync } from 'node:fs';
        export default function (pi) {
          pi.on('session_start', (_event, ctx) => {
            writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(ctx.getSystemPrompt()));
          });
        }
      `,
  );

  return { root, cwd, home, agentDir, capturePath, extension };
}

function startFor(scenario: Scenario): RuntimeStart {
  const start = runtimeStart();

  if (includesAddition(scenario, 'identity')) start.identity = 'IDENTITY_MARKER';
  if (includesAddition(scenario, 'profile'))
    start.profile = {
      id: 1,
      name: 'Test profile',
      instructions: 'PROFILE_MARKER',
      model: null,
      thinking_level: null,
      archived_at: null,
    };

  return start;
}

function optionsFor(fixture: Fixture, realPi: boolean, scenario: Scenario): PiOptions {
  const { root, cwd, home, agentDir, capturePath, extension } = fixture;
  const agentDirectories: Record<string, string | undefined> = {
    default: undefined,
    absolute: agentDir,
    relative: relative(cwd, agentDir),
    tilde: '~/customAgent',
    fileUrl: pathToFileURL(agentDir).href,
  };

  return {
    executable: realPi ? 'pi' : process.execPath,
    executableArgs: [
      ...(realPi
        ? ['--no-session', '--no-extensions', '--no-skills', '--no-context-files']
        : [resolve('tests/piFixture.mjs')]),
      ...(scenario.explicit ? ['--append-system-prompt', 'EXPLICIT_APPEND_MARKER'] : []),
    ],
    workingDirectory: relative(process.cwd(), cwd),
    environment: {
      PATH: process.env.PATH,
      TMPDIR: root,
      HOME: home,
      USERPROFILE: home,
      PI_OFFLINE: '1',
      PI_SKIP_VERSION_CHECK: '1',
      PI_CODING_AGENT_DIR: agentDirectories[scenario.directory],
      FIXTURE_ENV: capturePath,
    },
    packageRoot: realPi ? extension : undefined,
    memoryDirectory: includesAddition(scenario, 'memory') ? join(root, 'memory') : undefined,
    commandTimeoutMs: 15000,
    shutdownGraceMs: 100,
  };
}

// The real CLI checks run when Pi 1.5 is installed; fixture checks always run.
const piVersion = spawnSync('pi', ['--version'], {
  env: { PATH: process.env.PATH, HOME: tmpdir(), PI_OFFLINE: '1' },
  encoding: 'utf8',
}).stdout?.trim();

for (const realPi of [false, true]) {
  test.skipIf(realPi && piVersion !== '1.5.0').each(cases)(
    `${realPi ? 'Pi 1.5 effective prompt' : 'worker arguments'}: $name`,
    async (scenario) => {
      const fixture = createFixture(scenario);
      const pi = createPi(optionsFor(fixture, realPi, scenario));
      const runtime = pi.start(startFor(scenario));

      try {
        expect((await runtime.request({ type: 'get_state' })).success).toBe(true);
        assertCapture(fixture, realPi, scenario);
      } finally {
        await runtime.stop();
        await pi.close();
        rmSync(fixture.root, { recursive: true, force: true });
      }
    },
    20000,
  );
}
