#!/usr/bin/env node

import { configureTailscale } from './tailscale.js';
import { manageBackendService } from './backendService.js';

const args = process.argv.slice(2);

if (args[0] === 'backend' && args[1] === 'service' && args.length === 3) {
  try {
    manageBackendService(args[2]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Backend service command failed.');
    process.exitCode = 1;
  }
} else if (
  args[0] === 'backend' &&
  (args.length === 1 || (args.length === 2 && args[1] === '--tailscale'))
) {
  process.env.NODE_ENV ??= 'PROD';
  try {
    if (args[1] === '--tailscale') configureTailscale();
    await import('../server/main.js');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Backend startup failed.');
    process.exitCode = 1;
  }
} else if (args.length === 0 || (args.length === 1 && ['--help', '-h', 'help'].includes(args[0]))) {
  console.info(
    'Usage: matato-pi backend [--tailscale]\n       matato-pi backend service <install|status|uninstall>\n       matato-pi [--tailscale]\n\nRun backend without a desktop, or open the full app with the installed launcher.\nService install starts an opt-in login service on Linux or macOS using the current environment.\n--tailscale allows the HTTPS origin from the local Tailscale hostname and PORT (default 4000).\nConfigure Tailscale Serve separately to proxy that HTTPS port to the local backend.',
  );
} else {
  console.error('Invalid command. Run matato-pi --help.');
  process.exitCode = 1;
}
