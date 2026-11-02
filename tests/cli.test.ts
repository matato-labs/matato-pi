import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { parseCommand } from '../src/cli/index.js';
import {
  initialEnvironment,
  manageService,
  renderService,
  servicePaths,
  type ServiceOptions,
} from '../src/cli/service.js';

const roots: Array<string> = [];

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'pi-bot-cli-'));
  roots.push(home);
  const calls: Array<[string, Array<string>]> = [];
  let linger = 'no';
  const options: ServiceOptions = {
    home,
    node: '/opt/pi bot/runtime/node',
    entry: '/opt/pi bot/dist/cli/main.js',
    environment: {
      PATH: '/home/me/.local/bin:/usr/bin',
      PI_BOT_EXTERNAL_ORIGIN: 'https://bot.example.ts.net',
    },
    run: (file, args) => {
      calls.push([file, args]);
      if (file === 'id') return 'me\n';
      if (args[0] === 'enable-linger') linger = 'yes';
      if (args[0] === 'show-user') return `${linger}\n`;
      if (args.includes('show'))
        return 'ActiveState=active\nSubState=running\nUnitFileState=enabled\n';
      return '';
    },
  };

  return { options, calls, paths: servicePaths(home) };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('accepts only documented commands and rejects unused arguments', () => {
  for (const command of ['backend', 'install', 'status', 'restart', 'uninstall'])
    expect(parseCommand([command])).toBe(command);
  expect(parseCommand([])).toBe('help');
  expect(parseCommand(['--help'])).toBe('help');
  expect(() => parseCommand(['serve'])).toThrow('Invalid command');
  expect(() => parseCommand(['install', '--system'])).toThrow('Invalid command');
});

test('installs a user service, enables lingering, and creates a private persistent key', () => {
  const { options, calls, paths } = fixture();
  expect(manageService('install', options)).toContain('enabled at boot');
  const unit = readFileSync(paths.unit, 'utf8');
  expect(unit).toContain(
    'ExecStart="/opt/pi bot/runtime/node" "/opt/pi bot/dist/cli/main.js" backend',
  );
  expect(unit).toContain('KillMode=mixed');
  expect(unit).toContain('Environment="PATH=/home/me/.local/bin:/usr/bin"');
  const environment = readFileSync(paths.environment, 'utf8');
  expect(environment).toContain('NODE_ENV="PROD"');
  expect(environment).toContain('PI_BOT_EXTERNAL_ORIGIN="https://bot.example.ts.net"');
  const key = environment.match(/PI_BOT_SECRETS_KEY="([^"]+)"/)?.[1];
  expect(Buffer.from(key ?? '', 'base64')).toHaveLength(32);
  expect(statSync(paths.environment).mode & 0o777).toBe(0o600);
  expect(calls).toContainEqual(['loginctl', ['enable-linger', 'me']]);
  expect(calls.at(-1)).toEqual(['systemctl', ['--user', 'enable', '--now', 'pi-bot.service']]);
  expect(calls.findIndex(([, args]) => args[0] === 'enable-linger')).toBeLessThan(
    calls.findIndex(([, args]) => args.includes('daemon-reload')),
  );
});

test('repair preserves the configuration and secret key without restarting active work', () => {
  const { options, calls, paths } = fixture();
  manageService('install', options);
  const environment = readFileSync(paths.environment, 'utf8');
  options.environment.PI_BOT_SECRETS_KEY = 'different';
  manageService('install', options);
  expect(readFileSync(paths.environment, 'utf8')).toBe(environment);
  expect(calls.filter(([, args]) => args[0] === 'enable-linger')).toHaveLength(1);
  expect(calls.some(([, args]) => args.includes('restart'))).toBe(false);
});

test('does not create a new key for an existing database or discard a supplied key', () => {
  const { options } = fixture();
  const data = join(options.home, '.config/pi-bot');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'pi-bot.sqlite3'), 'existing data');
  expect(initialEnvironment(options.home, {})).not.toContain('PI_BOT_SECRETS_KEY');
  expect(initialEnvironment(options.home, { PI_BOT_SECRETS_KEY: 'existing-key' })).toContain(
    'PI_BOT_SECRETS_KEY="existing-key"',
  );
});

test('permission failures leave service files untouched and explain the recovery command', () => {
  const { options, paths } = fixture();
  const run = options.run;
  options.run = (file, args) => {
    if (args[0] === 'enable-linger') throw new Error('permission denied');
    return run(file, args);
  };
  expect(() => manageService('install', options)).toThrow('sudo loginctl enable-linger');
  expect(existsSync(paths.unit)).toBe(false);
  expect(existsSync(paths.environment)).toBe(false);
});

test('a missing user manager does not write service files', () => {
  const { options, paths } = fixture();
  const run = options.run;
  options.run = (file, args) => {
    if (file === 'systemctl') throw new Error('No user manager');
    return run(file, args);
  };
  expect(() => manageService('install', options)).toThrow('No user manager');
  expect(existsSync(paths.unit)).toBe(false);
});

test('reports missing installation and service and lingering status', () => {
  const { options } = fixture();
  expect(manageService('status', options)).toContain('not installed');
  expect(() => manageService('restart', options)).toThrow('not installed');
  manageService('install', options);
  expect(manageService('status', options)).toContain('ActiveState=active');
  expect(manageService('status', options)).toContain('Linger=yes');
});

test('restart is explicit and uninstall keeps configuration and all user data', () => {
  const { options, calls, paths } = fixture();
  manageService('install', options);
  const database = join(options.home, '.config/pi-bot/pi-bot.sqlite3');
  writeFileSync(database, 'keep this');
  expect(manageService('restart', options)).toContain('interrupted');
  expect(calls.at(-1)).toEqual(['systemctl', ['--user', 'restart', 'pi-bot.service']]);
  manageService('uninstall', options);
  expect(existsSync(paths.unit)).toBe(false);
  expect(existsSync(paths.environment)).toBe(true);
  expect(readFileSync(database, 'utf8')).toBe('keep this');
});

test('a failed stop retains the unit and configuration', () => {
  const { options, paths } = fixture();
  manageService('install', options);
  options.run = () => {
    throw new Error('stop failed');
  };
  expect(() => manageService('uninstall', options)).toThrow('stop failed');
  expect(existsSync(paths.unit)).toBe(true);
  expect(existsSync(paths.environment)).toBe(true);
});

test('quotes service paths and rejects line injection before changing the machine', () => {
  const { options, calls, paths } = fixture();
  const text = renderService({
    ...options,
    node: '/opt/50%/$node/bin/node',
    entry: '/opt/$cli/main.js',
  });
  expect(text).toContain('ExecStart="/opt/50%%/$node/bin/node" "/opt/$$cli/main.js" backend');
  options.environment.PATH = '/bin\nExecStart=/bad';
  expect(() => manageService('install', options)).toThrow('newlines');
  expect(calls).toHaveLength(0);
  expect(existsSync(paths.unit)).toBe(false);
});

test('keeps shell characters literal in the systemd environment file', () => {
  const { options } = fixture();
  const text = initialEnvironment(options.home, {
    PORT: '4000',
    PI_BOT_SECRETS_KEY: 'a"b\\c$HOME%h',
  });
  expect(text).toContain('PI_BOT_SECRETS_KEY="a\\"b\\\\c$HOME%h"');
  expect(() => initialEnvironment(options.home, { PORT: '4000\nEVIL=yes' })).toThrow('newlines');
});
