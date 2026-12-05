import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { MountFolders } from '../shared/desktop.ts';

const run = promisify(execFile);

interface Container {
  Config: { Labels: Record<string, string> };
  HostConfig: { PortBindings: Record<string, Array<{ HostIp: string; HostPort: string }>> };
  Mounts: Array<{ Type: string; Source: string; Destination: string; RW: boolean }>;
}

function matchingServer(container: Container, folders: MountFolders, port: string) {
  const hasMount = (path: string, writable: boolean) =>
    container.Mounts.some(
      (mount) =>
        mount.Type === 'bind' &&
        mount.Source === path &&
        mount.Destination === path &&
        mount.RW === writable,
    );
  const bindings = container.HostConfig.PortBindings[`${port}/tcp`];
  return (
    container.Config.Labels['io.matato-pi.managed'] === 'server-v1' &&
    bindings?.length === 1 &&
    bindings[0].HostIp === '127.0.0.1' &&
    bindings[0].HostPort === port &&
    hasMount(folders.data, true) &&
    hasMount(folders.pi, true) &&
    hasMount(`${folders.data}.lock`, false)
  );
}

/** Compose up may recreate a stopped server. Never adopt another project's data or port. */
export async function checkDockerProject(
  env: NodeJS.ProcessEnv,
  folders: MountFolders,
  port: string,
) {
  const options = { env, timeout: 5000 };
  const existing = await run(
    'docker',
    ['ps', '-aq', '--filter', 'label=com.docker.compose.project=matato-pi'],
    options,
  );
  const ids = existing.stdout.trim().split(/\s+/).filter(Boolean);
  if (!ids.length) return;
  const conflict =
    'The matato-pi Docker project already exists with different settings. Use its original folders and port, or stop and remove that project yourself after a backup.';
  if (!ids.every((id) => /^[0-9a-f]{12,64}$/.test(id))) throw new Error(conflict);
  const result = await run('docker', ['container', 'inspect', ...ids], options);
  const containers: Array<Container> = JSON.parse(result.stdout);
  const servers = containers.filter(
    (entry) => entry.Config.Labels['com.docker.compose.service'] === 'server',
  );
  if (servers.length !== 1 || !matchingServer(servers[0], folders, port)) throw new Error(conflict);
  return servers[0].Config.Labels['io.matato-pi.start-token'] || 'manual';
}

export async function stopNewServer(env: NodeJS.ProcessEnv, token: string) {
  const args = [
    'ps',
    '-aq',
    '--no-trunc',
    '--filter',
    'label=com.docker.compose.project=matato-pi',
    '--filter',
    'label=com.docker.compose.service=server',
    '--filter',
    'label=io.matato-pi.managed=server-v1',
    '--filter',
    `label=io.matato-pi.start-token=${token}`,
  ];
  const found = await run('docker', args, { env, timeout: 5000 });
  const id = found.stdout.trim();
  if (!id) return;
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Unconfirmed server identity.');
  await run('docker', ['stop', id], { env, timeout: 75_000 });
}
