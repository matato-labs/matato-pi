import Database from 'better-sqlite3';

import { createSessionsRepository } from '../../src/storage/sessionsRepository.js';

const database = new Database(process.argv[2]!);

database.pragma('busy_timeout = 5000');

const repository = createSessionsRepository(database);

process.on('message', (message) => {
  if (message !== 'claim') return;

  const turn = repository.claim(process.argv[3]!);

  process.send?.({ type: 'claimed', id: turn?.id ?? null }, () => {
    database.close();
    process.disconnect?.();
  });
});
process.send?.({ type: 'ready' });
