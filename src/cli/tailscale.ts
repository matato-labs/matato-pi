import { execFileSync } from 'node:child_process';

function readTailscaleStatus(): string {
  try {
    return execFileSync('tailscale', ['status', '--json'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new Error('Tailscale CLI not found. Install tailscale and sign in first.');
    }
    throw new Error('Could not read Tailscale status. Check that Tailscale is running.');
  }
}

function tailscaleHostname(): string {
  const output = readTailscaleStatus();
  let status: { BackendState?: string; Self?: { DNSName?: string } } | null;

  try {
    status = JSON.parse(output);
  } catch {
    throw new Error('Tailscale status returned malformed JSON.');
  }

  if (status?.BackendState !== 'Running') {
    throw new Error('Tailscale is not running. Start Tailscale and sign in first.');
  }

  const dnsName = status.Self?.DNSName;
  const hostname = typeof dnsName === 'string' ? dnsName.replace(/\.$/, '') : '';

  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$/i.test(hostname)) {
    throw new Error('Tailscale status must include a valid Self.DNSName ending in .ts.net.');
  }

  return hostname;
}

export function configureTailscale(): void {
  const hostname = tailscaleHostname();
  const port = process.env.PORT ?? '4000';

  if (
    !/^\d+$/.test(port) ||
    !Number.isInteger(Number(port)) ||
    Number(port) < 1 ||
    Number(port) > 65535
  ) {
    throw new Error('PORT must be an integer from 1 to 65535 for --tailscale.');
  }

  process.env.MATATO_PI_EXTERNAL_ORIGIN = new URL(`https://${hostname}:${Number(port)}`).origin;
}
