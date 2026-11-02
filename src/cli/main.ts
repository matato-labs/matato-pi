#!/usr/bin/env node

import { fileURLToPath } from 'node:url';

import { help, parseCommand } from './index.js';
import { localServiceOptions, manageService } from './service.js';

async function main() {
  const command = parseCommand(process.argv.slice(2));
  if (command === 'help') {
    console.info(help);
    return;
  }
  if (command === 'backend') {
    process.env.NODE_ENV ??= 'PROD';
    await import('../server/main.js');
    return;
  }
  if (process.platform !== 'linux')
    throw new Error(
      'Boot startup currently requires Linux with systemd. Use pi-bot backend on other systems.',
    );
  if (process.getuid?.() === 0)
    throw new Error(
      'Run pi-bot as your normal user, not root. Only enabling lingering may need sudo.',
    );

  console.info(manageService(command, localServiceOptions(fileURLToPath(import.meta.url))));
}

void main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
