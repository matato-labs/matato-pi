#!/usr/bin/env node

export {};

const args = process.argv.slice(2);

if (args.length === 1 && args[0] === 'backend') {
  process.env.NODE_ENV ??= 'PROD';
  await import('../server/main.js');
} else if (args.length === 0 || (args.length === 1 && ['--help', '-h', 'help'].includes(args[0]))) {
  console.info(
    'Usage: pi-bot backend\n\nRun the backend without a desktop. Open Pi Bot from the OS app launcher for the full app.',
  );
} else {
  console.error('Invalid command. Run pi-bot --help.');
  process.exitCode = 1;
}
