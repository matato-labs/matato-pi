import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { manageBackendService } from '../src/cli/backendService.ts';

type OsModule = typeof import('node:os');

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<OsModule>()),
  homedir: vi.fn(),
  platform: vi.fn(),
}));

let home: string;
const originalExecPath = process.execPath;
const linuxFile = () => join(home, '.config/systemd/user/matato-pi-backend.service');
const macFile = () => join(home, 'Library/LaunchAgents/com.matato-pi.backend.plist');
const target = () => `gui/${process.getuid!()}/com.matato-pi.backend`;
const commands = () => vi.mocked(execFileSync).mock.calls.map(([command, args]) => [command, args]);
const failure = (status = 1) =>
  Object.assign(new Error('private secret manager output'), { status });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'backend-service-'));
  vi.mocked(homedir).mockReturnValue(home);
  vi.mocked(platform).mockReturnValue('linux');
  vi.mocked(execFileSync).mockReset();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.stubEnv('PORT', undefined);
  vi.stubEnv('MATATO_PI_EXTERNAL_ORIGIN', undefined);
  vi.stubEnv('MATATO_PI_SECRETS_KEY', undefined);
  vi.stubEnv('PATH', '/tools/mise/shims:/usr/bin');
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.execPath = originalExecPath;
});

it('installs a private Linux service with pinned absolute paths and the preserved environment', () => {
  vi.stubEnv('PORT', '8443');
  vi.stubEnv('MATATO_PI_EXTERNAL_ORIGIN', 'https://backend.example:8443');
  vi.stubEnv('MATATO_PI_SECRETS_KEY', 'private-secret');

  manageBackendService('install');

  const contents = readFileSync(linuxFile(), 'utf8');
  expect(contents).toContain(`ExecStart="${resolve(process.execPath)}"`);
  expect(contents).toContain(`"${resolve(process.argv[1])}" "backend"`);
  expect(contents).toContain('Restart=on-failure');
  expect(contents).toContain('WantedBy=default.target');
  for (const entry of [
    'PORT=8443',
    'MATATO_PI_EXTERNAL_ORIGIN=https://backend.example:8443',
    'MATATO_PI_SECRETS_KEY=private-secret',
    'PATH=/tools/mise/shims:/usr/bin',
    'ELECTRON_RUN_AS_NODE=1',
    'NODE_ENV=PROD',
  ])
    expect(contents).toContain(`Environment="${entry}"`);
  expect(statSync(linuxFile()).mode & 0o777).toBe(0o600);
  expect(statSync(dirname(linuxFile())).mode & 0o777).toBe(0o700);
  expect(commands()).toEqual([
    ['systemctl', ['--user', 'daemon-reload']],
    ['systemctl', ['--user', 'enable', '--now', 'matato-pi-backend.service']],
  ]);
  expect(JSON.stringify(commands())).not.toContain('private-secret');
  expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('private-secret');
});

it('does not chmod shared directories or overwrite an existing configuration', () => {
  mkdirSync(dirname(linuxFile()), { recursive: true, mode: 0o755 });
  const mode = statSync(dirname(linuxFile())).mode;
  writeFileSync(linuxFile(), 'existing');

  expect(() => manageBackendService('install')).toThrow(/uninstall.*reinstall/);
  expect(readFileSync(linuxFile(), 'utf8')).toBe('existing');
  expect(statSync(dirname(linuxFile())).mode).toBe(mode);
  expect(execFileSync).not.toHaveBeenCalled();
});

it('escapes systemd quotes, backslashes, percent specifiers, and executable dollar expansion', () => {
  vi.stubEnv('MATATO_PI_SECRETS_KEY', 'a"\\%n$HOME');
  process.execPath = '/runtime/$HOME/%i/"node"';

  manageBackendService('install');

  const contents = readFileSync(linuxFile(), 'utf8');
  expect(contents).toContain('Environment="MATATO_PI_SECRETS_KEY=a\\"\\\\%%n$HOME"');
  expect(contents).toContain('ExecStart="/runtime/$$HOME/%%i/\\"node\\""');
});

it('installs a private LaunchAgent with escaped XML, RunAtLoad, and failure restart', () => {
  vi.mocked(platform).mockReturnValue('darwin');
  vi.stubEnv('MATATO_PI_SECRETS_KEY', `<&>"' $PATH %n \\`);
  process.execPath = '/runtime/<&>"node"';

  manageBackendService('install');

  const contents = readFileSync(macFile(), 'utf8');
  expect(contents).toContain('&lt;&amp;&gt;&quot;&apos; $PATH %n \\');
  expect(contents).toContain('<key>RunAtLoad</key><true/>');
  expect(contents).toContain('<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>');
  expect(contents).toContain('<string>/runtime/&lt;&amp;&gt;&quot;node&quot;</string>');
  expect(contents).toContain(
    `<string>${resolve(process.argv[1])}</string><string>backend</string>`,
  );
  expect(contents).toContain('<key>ELECTRON_RUN_AS_NODE</key><string>1</string>');
  expect(contents).toContain('<key>NODE_ENV</key><string>PROD</string>');
  expect(statSync(macFile()).mode & 0o777).toBe(0o600);
  expect(statSync(dirname(macFile())).mode & 0o777).toBe(0o700);
  expect(commands()).toEqual([
    ['launchctl', ['enable', target()]],
    ['launchctl', ['bootstrap', `gui/${process.getuid!()}`, macFile()]],
  ]);
});

it.each(['0', '65536', '1.5', '', '443\n', '1e3', 'Infinity'])(
  'rejects invalid PORT %j before writing',
  (port) => {
    vi.stubEnv('PORT', port);
    expect(() => manageBackendService('install')).toThrow(/PORT/);
    expect(existsSync(linuxFile())).toBe(false);
    expect(execFileSync).not.toHaveBeenCalled();
  },
);

it.each([
  'http://example.com',
  'https://user:private-secret@example.com',
  'https://example.com/path',
])('rejects invalid origin %s without exposing it', (origin) => {
  vi.stubEnv('MATATO_PI_EXTERNAL_ORIGIN', origin);
  expect(() => manageBackendService('install')).toThrow(/exact root HTTPS URL/);
  expect(() => manageBackendService('install')).not.toThrow(/private-secret/);
  expect(existsSync(linuxFile())).toBe(false);
});

it.each(['linux', 'darwin'] as const)('rejects environment injection on %s', (os) => {
  vi.mocked(platform).mockReturnValue(os);
  vi.stubEnv('MATATO_PI_SECRETS_KEY', 'private-secret\n[Install]\nWantedBy=evil.target');
  expect(() => manageBackendService('install')).toThrow(/control/);
  expect(existsSync(linuxFile())).toBe(false);
  expect(existsSync(macFile())).toBe(false);
  expect(execFileSync).not.toHaveBeenCalled();
});

it.each(['linux', 'darwin'] as const)(
  'retains configuration on %s installation failure without exposing diagnostics',
  (os) => {
    vi.mocked(platform).mockReturnValue(os);
    vi.mocked(execFileSync).mockImplementation(() => {
      throw failure();
    });
    expect(() => manageBackendService('install')).toThrow(/retained/);
    expect(existsSync(os === 'linux' ? linuxFile() : macFile())).toBe(true);
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('private secret');
  },
);

it.each(['linux', 'darwin'] as const)('queries %s status without printing manager output', (os) => {
  vi.mocked(platform).mockReturnValue(os);
  vi.mocked(execFileSync).mockReturnValue(Buffer.from('private secret manager output'));
  manageBackendService('status');
  expect(commands()).toEqual(
    os === 'linux'
      ? [
          [
            'systemctl',
            ['--user', 'status', '--no-pager', '--lines=0', 'matato-pi-backend.service'],
          ],
        ]
      : [['launchctl', ['print', target()]]],
  );
  expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('private secret');
  expect(existsSync(linuxFile())).toBe(false);
  expect(existsSync(macFile())).toBe(false);
});

it.each(['linux', 'darwin'] as const)('does not delete %s configuration on stop failure', (os) => {
  vi.mocked(platform).mockReturnValue(os);
  manageBackendService('install');
  vi.mocked(execFileSync).mockReset();
  if (os === 'darwin') vi.mocked(execFileSync).mockReturnValueOnce(Buffer.from('loaded'));
  vi.mocked(execFileSync).mockImplementation(() => {
    throw failure();
  });
  expect(() => manageBackendService('uninstall')).toThrow(/retained/);
  expect(existsSync(os === 'linux' ? linuxFile() : macFile())).toBe(true);
});

it.each(['linux', 'darwin'] as const)(
  'stops and disables %s before deleting configuration',
  (os) => {
    vi.mocked(platform).mockReturnValue(os);
    manageBackendService('install');
    vi.mocked(execFileSync).mockReset();
    vi.mocked(execFileSync).mockImplementation((_command, args) => {
      if (!args?.includes('daemon-reload'))
        expect(existsSync(os === 'linux' ? linuxFile() : macFile())).toBe(true);
      return Buffer.from('loaded');
    });
    manageBackendService('uninstall');
    expect(existsSync(os === 'linux' ? linuxFile() : macFile())).toBe(false);
    expect(commands()).toEqual(
      os === 'linux'
        ? [
            ['systemctl', ['--user', 'disable', '--now', 'matato-pi-backend.service']],
            ['systemctl', ['--user', 'daemon-reload']],
          ]
        : [
            ['launchctl', ['print', target()]],
            ['launchctl', ['bootout', target()]],
            ['launchctl', ['disable', target()]],
          ],
    );
  },
);

it('reports that configuration was removed when the final Linux reload fails', () => {
  manageBackendService('install');
  vi.mocked(execFileSync).mockReset();
  vi.mocked(execFileSync)
    .mockReturnValueOnce(Buffer.from(''))
    .mockImplementationOnce(() => {
      throw failure();
    });

  expect(() => manageBackendService('uninstall')).toThrow(/configuration removed.*reload failed/);
  expect(existsSync(linuxFile())).toBe(false);
});

it('retains the LaunchAgent when disable fails after a successful bootout', () => {
  vi.mocked(platform).mockReturnValue('darwin');
  manageBackendService('install');
  vi.mocked(execFileSync).mockReset();
  vi.mocked(execFileSync)
    .mockReturnValueOnce(Buffer.from('loaded'))
    .mockReturnValueOnce(Buffer.from(''))
    .mockImplementationOnce(() => {
      throw failure();
    });

  expect(() => manageBackendService('uninstall')).toThrow(/retained/);
  expect(existsSync(macFile())).toBe(true);
});

it('retains the unit when enable fails after a successful reload', () => {
  vi.mocked(execFileSync)
    .mockReturnValueOnce(Buffer.from(''))
    .mockImplementationOnce(() => {
      throw failure();
    });

  expect(() => manageBackendService('install')).toThrow(/retained/);
  expect(existsSync(linuxFile())).toBe(true);
  expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('private secret');
});

it('removes an already unloaded LaunchAgent only after disabling it', () => {
  vi.mocked(platform).mockReturnValue('darwin');
  manageBackendService('install');
  vi.mocked(execFileSync).mockReset();
  vi.mocked(execFileSync).mockImplementationOnce(() => {
    throw failure(113);
  });
  manageBackendService('uninstall');
  expect(commands()).toEqual([
    ['launchctl', ['print', target()]],
    ['launchctl', ['disable', target()]],
  ]);
  expect(existsSync(macFile())).toBe(false);
});

it('does not treat an arbitrary query failure as an unloaded LaunchAgent', () => {
  vi.mocked(platform).mockReturnValue('darwin');
  manageBackendService('install');
  vi.mocked(execFileSync).mockReset();
  vi.mocked(execFileSync).mockImplementation(() => {
    throw failure(1);
  });
  expect(() => manageBackendService('uninstall')).toThrow(/Could not query/);
  expect(existsSync(macFile())).toBe(true);
  expect(execFileSync).toHaveBeenCalledTimes(1);
});

it('reports an already unloaded LaunchAgent', () => {
  vi.mocked(platform).mockReturnValue('darwin');
  vi.mocked(execFileSync).mockImplementation(() => {
    throw failure(113);
  });
  manageBackendService('status');
  expect(console.info).toHaveBeenCalledWith('Backend login service is not loaded.');
});

it('rejects unsupported platforms and invalid actions without side effects', () => {
  vi.mocked(platform).mockReturnValue('win32');
  expect(() => manageBackendService('install')).toThrow(/only on Linux and macOS/);
  expect(() => manageBackendService('restart')).toThrow(/install, status, or uninstall/);
  expect(execFileSync).not.toHaveBeenCalled();
  expect(existsSync(linuxFile())).toBe(false);
});
