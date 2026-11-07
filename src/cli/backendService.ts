import { execFileSync } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { validateExternalOrigin } from '../server/security.js';

const unit = 'matato-pi-backend.service';
const label = 'com.matato-pi.backend';

function validateText(value: string): string {
  // eslint-disable-next-line no-control-regex -- Reject service directive injection and invalid XML.
  if (/[\x00-\x1f\x7f\ud800-\udfff\ufffe\uffff]/u.test(value)) {
    throw new Error('Service configuration must not contain control or invalid XML characters.');
  }
  return value;
}

function environment(): Array<[string, string]> {
  const port = process.env.PORT;
  if (port !== undefined && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    throw new Error('PORT must be an integer from 1 to 65535.');
  }
  try {
    validateExternalOrigin(process.env.MATATO_PI_EXTERNAL_ORIGIN);
  } catch {
    throw new Error('MATATO_PI_EXTERNAL_ORIGIN must be an exact root HTTPS URL.');
  }

  const values: Array<[string, string]> = [
    ['NODE_ENV', 'PROD'],
    ['ELECTRON_RUN_AS_NODE', '1'],
  ];
  for (const key of ['PORT', 'MATATO_PI_EXTERNAL_ORIGIN', 'MATATO_PI_SECRETS_KEY', 'PATH']) {
    const value = process.env[key];
    if (value !== undefined) values.push([key, validateText(value)]);
  }
  return values;
}

function systemdQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
}

function xml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&apos;',
    };
    return entities[character];
  });
}

function serviceContents(linux: boolean): string {
  if (!process.argv[1]) throw new Error('Cannot determine the CLI entry point.');
  const args = [resolve(process.execPath), resolve(process.argv[1]), 'backend'].map(validateText);
  const env = environment();
  if (linux) {
    const command = args.map((value) => systemdQuote(value.replace(/\$/g, '$$$$'))).join(' ');
    return [
      '[Unit]',
      'Description=Matato Pi backend',
      '',
      '[Service]',
      `ExecStart=${command}`,
      ...env.map(([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`),
      'Restart=on-failure',
      '',
      '[Install]',
      'WantedBy=default.target',
      '',
    ].join('\n');
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map((value) => `<string>${xml(value)}</string>`).join('')}</array>
<key>EnvironmentVariables</key><dict>${env.map(([key, value]) => `<key>${key}</key><string>${xml(value)}</string>`).join('')}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict></plist>
`;
}

function run(command: string, args: Array<string>): void {
  try {
    execFileSync(command, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
  } catch {
    // Manager diagnostics can contain the persisted environment, including secrets.
    throw new Error(
      `${command} ${args[0]} failed. Service configuration was retained; check the user service manager.`,
    );
  }
}

function launchAgentLoaded(target: string): boolean {
  try {
    execFileSync('launchctl', ['print', target], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
    return true;
  } catch (error) {
    if (error instanceof Error && 'status' in error && error.status === 113) return false;
    throw new Error('Could not query the LaunchAgent. Service configuration was retained.');
  }
}

function installService(linux: boolean, file: string, domain: string, target: string): void {
  const contents = serviceContents(linux);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(file, contents, { flag: 'wx', mode: 0o600 });
  } catch {
    throw new Error(
      'Cannot create service configuration. If it already exists, uninstall it before reinstalling.',
    );
  }
  if (linux) {
    run('systemctl', ['--user', 'daemon-reload']);
    run('systemctl', ['--user', 'enable', '--now', unit]);
  } else {
    run('launchctl', ['enable', target]);
    run('launchctl', ['bootstrap', domain, file]);
  }
  console.info('Backend login service installed and started.');
}

function serviceStatus(linux: boolean, target: string): void {
  if (linux) run('systemctl', ['--user', 'status', '--no-pager', '--lines=0', unit]);
  else if (!launchAgentLoaded(target)) {
    console.info('Backend login service is not loaded.');
    return;
  }
  console.info(linux ? 'Backend login service is active.' : 'Backend login service is loaded.');
}

function uninstallService(linux: boolean, file: string, target: string): void {
  if (linux) run('systemctl', ['--user', 'disable', '--now', unit]);
  else {
    if (launchAgentLoaded(target)) run('launchctl', ['bootout', target]);
    run('launchctl', ['disable', target]);
  }
  removeConfiguration(file);
  if (linux) {
    try {
      run('systemctl', ['--user', 'daemon-reload']);
    } catch {
      throw new Error(
        'Service configuration removed, but reload failed. Run systemctl --user daemon-reload.',
      );
    }
  }
  console.info('Backend login service uninstalled.');
}

function removeConfiguration(file: string): void {
  try {
    unlinkSync(file);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
}

/** Manage an explicitly requested, per-user backend login service without a custom daemon. */
export function manageBackendService(action: string): void {
  if (!['install', 'status', 'uninstall'].includes(action)) {
    throw new Error('Backend service action must be install, status, or uninstall.');
  }
  const os = platform();
  if (os !== 'linux' && os !== 'darwin') {
    throw new Error('Backend login services are supported only on Linux and macOS.');
  }
  const linux = os === 'linux';
  const file = linux
    ? join(homedir(), '.config', 'systemd', 'user', unit)
    : join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
  const domain = linux ? '' : `gui/${process.getuid!()}`;
  const target = `${domain}/${label}`;

  if (action === 'install') installService(linux, file, domain, target);
  else if (action === 'status') serviceStatus(linux, target);
  else uninstallService(linux, file, target);
}
