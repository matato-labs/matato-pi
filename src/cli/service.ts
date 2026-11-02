import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export type ServiceCommand = 'install' | 'status' | 'restart' | 'uninstall';

type Run = (file: string, args: Array<string>) => string;

export interface ServiceOptions {
  home: string;
  node: string;
  entry: string;
  environment: NodeJS.ProcessEnv;
  run: Run;
}

export function servicePaths(home: string) {
  return {
    unit: join(home, '.config/systemd/user/pi-bot.service'),
    environment: join(home, '.config/pi-bot/backend.env'),
  };
}

function quote(value: string) {
  if (/[\r\n\0]/.test(value)) throw new Error('Service values must not contain newlines or NUL.');
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function unitQuote(value: string) {
  return quote(value.replaceAll('%', '%%'));
}

export function renderService(options: Omit<ServiceOptions, 'run'>) {
  const paths = servicePaths(options.home);
  const path = options.environment.PATH ?? '/usr/local/bin:/usr/bin:/bin';

  return [
    '[Unit]',
    'Description=Pi Bot backend',
    'StartLimitIntervalSec=300',
    'StartLimitBurst=5',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${unitQuote(options.home)}`,
    `Environment=${unitQuote(`PATH=${path}`)}`,
    `EnvironmentFile=${unitQuote(paths.environment)}`,
    `ExecStart=${unitQuote(options.node)} ${unitQuote(options.entry.replaceAll('$', () => '$$'))} backend`,
    'Restart=on-failure',
    'RestartSec=5',
    'KillMode=mixed',
    'TimeoutStopSec=120',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

export function initialEnvironment(home: string, environment: NodeJS.ProcessEnv) {
  const mode = environment.NODE_ENV ?? 'PROD';
  const data = join(home, '.config', mode === 'PROD' ? 'pi-bot' : 'pi-bot-dev');
  // Never replace the key for an existing database without an explicit operator choice.
  const key =
    environment.PI_BOT_SECRETS_KEY ??
    (existsSync(join(data, 'pi-bot.sqlite3')) ? undefined : randomBytes(32).toString('base64'));
  const values = {
    NODE_ENV: mode,
    PORT: environment.PORT ?? '4000',
    PI_BOT_EXTERNAL_ORIGIN: environment.PI_BOT_EXTERNAL_ORIGIN,
    PI_BOT_SECRETS_KEY: key,
  };

  return (
    Object.entries(values)
      .filter((entry): entry is [string, string] => entry[1] !== undefined)
      .map(([name, value]) => `${name}=${quote(value)}`)
      .join('\n') + '\n'
  );
}

function install(options: ServiceOptions) {
  const { home, run } = options;
  const paths = servicePaths(home);
  const unit = renderService(options);
  const environment = existsSync(paths.environment)
    ? undefined
    : initialEnvironment(home, options.environment);

  // Resolve permissions before writing files or changing a running service.
  const user = run('id', ['-un']).trim();
  const linger = run('loginctl', ['show-user', user, '--property=Linger', '--value']).trim();
  if (linger !== 'yes') {
    try {
      run('loginctl', ['enable-linger', user]);
    } catch {
      throw new Error(
        'Boot startup needs permission. Run sudo loginctl enable-linger "$(id -un)", then retry pi-bot install as your normal user.',
      );
    }
    if (run('loginctl', ['show-user', user, '--property=Linger', '--value']).trim() !== 'yes')
      throw new Error('Lingering is still disabled. Enable it before installing Pi Bot.');
  }
  run('systemctl', ['--user', 'show-environment']);

  mkdirSync(dirname(paths.unit), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(paths.environment), { recursive: true, mode: 0o700 });
  if (environment !== undefined)
    writeFileSync(paths.environment, environment, { mode: 0o600, flag: 'wx' });
  writeFileSync(paths.unit, unit, { mode: 0o600 });
  run('systemctl', ['--user', 'daemon-reload']);
  run('systemctl', ['--user', 'enable', '--now', 'pi-bot.service']);

  return `Backend enabled at boot. Configuration: ${paths.environment}\nRun pi-bot restart after configuration changes. Re-running install does not interrupt an already running backend; run restart to use an updated runtime.\nLogs: journalctl --user -u pi-bot -f`;
}

function status(options: ServiceOptions) {
  const paths = servicePaths(options.home);
  if (!existsSync(paths.unit)) return 'Backend is not installed. Run pi-bot install.';

  const state = options
    .run('systemctl', [
      '--user',
      'show',
      'pi-bot.service',
      '--property=ActiveState,SubState,UnitFileState,ExecMainStatus',
    ])
    .trim();
  const user = options.run('id', ['-un']).trim();
  const linger = options
    .run('loginctl', ['show-user', user, '--property=Linger', '--value'])
    .trim();

  return `${state}\nLinger=${linger}\nConfiguration: ${paths.environment}\nLogs: journalctl --user -u pi-bot -f`;
}

export function manageService(command: ServiceCommand, options: ServiceOptions) {
  const paths = servicePaths(options.home);
  if (command === 'install') return install(options);
  if (command === 'status') return status(options);
  if (!existsSync(paths.unit)) throw new Error('Backend is not installed. Run pi-bot install.');
  if (command === 'restart') {
    options.run('systemctl', ['--user', 'restart', 'pi-bot.service']);
    return 'Backend restarted. Active work and remote connections were interrupted.';
  }

  // Keep the unit and all user data if stopping fails.
  options.run('systemctl', ['--user', 'disable', '--now', 'pi-bot.service']);
  rmSync(paths.unit);
  options.run('systemctl', ['--user', 'daemon-reload']);
  return 'Backend removed from startup. Configuration, secret key, user data, and runtime were kept.';
}

export function localServiceOptions(entry: string): ServiceOptions {
  return {
    home: homedir(),
    node: process.execPath,
    entry,
    environment: process.env,
    run: (file, args) =>
      execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  };
}
