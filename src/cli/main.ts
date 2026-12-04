#!/usr/bin/env node

import { configureTailscale } from './tailscale.ts';

const args = process.argv.slice(2);

if (
  args[0] === 'backend' &&
  (args.length === 1 || (args.length === 2 && args[1] === '--tailscale'))
) {
  process.env.NODE_ENV ??= 'PROD';
  try {
    if (args[1] === '--tailscale') configureTailscale();
    await import('../server/main.ts');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Backend startup failed.');
    process.exitCode = 1;
  }
} else if (args.length === 0 || (args.length === 1 && ['--help', '-h', 'help'].includes(args[0]))) {
  console.info(
    'Development usage: tsx src/cli/main.ts backend [--tailscale]\nThe supported server deployment uses Docker Compose. Install Matato Pi Desktop separately.',
  );
} else {
  console.error('Invalid development command. Use --help.');
  process.exitCode = 1;
}
