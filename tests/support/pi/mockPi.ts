import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { MockLog, PiScenario } from './scenario.ts';

export function createMockPi(root: string, scenario: PiScenario = {}) {
  const bin = join(root, 'bin');
  const scenarioPath = join(root, 'piScenario.json');
  const logPath = join(root, 'piCommands.jsonl');
  const worker = fileURLToPath(new URL('./worker.ts', import.meta.url));
  mkdirSync(bin, { recursive: true });
  writeFileSync(logPath, '');

  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const args = [
    process.execPath,
    '--experimental-strip-types',
    worker,
    '--mock-scenario',
    scenarioPath,
    '--mock-log',
    logPath,
  ];
  const executable = join(bin, process.platform === 'win32' ? 'pi.cmd' : 'pi');
  writeFileSync(
    executable,
    process.platform === 'win32'
      ? `@echo off\r\n${args.map((arg) => `"${arg}"`).join(' ')} %*\r\n`
      : `#!/bin/sh\nexec ${args.map(quote).join(' ')} "$@"\n`,
  );
  chmodSync(executable, 0o700);

  function configure(next: PiScenario): void {
    writeFileSync(scenarioPath, JSON.stringify(next));
  }
  configure(scenario);

  return {
    path: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    configure,
    records(): Array<MockLog> {
      return readFileSync(logPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as MockLog);
    },
    commands() {
      return this.records().flatMap((record) =>
        record.type === 'command' ? [record.command] : [],
      );
    },
    runningPids(): Array<number> {
      const pids = this.records().flatMap((record) =>
        record.type === 'start' ? [record.pid] : [],
      );
      return [...new Set(pids)].filter((pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false;
          throw error;
        }
      });
    },
  };
}
