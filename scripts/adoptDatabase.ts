import Database from 'better-sqlite3';
import { chmodSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { migrateLegacyAutomations, openDatabase } from '../src/storage/database.js';

// SQLite backup includes committed WAL pages. The source and encryption key remain rollback data.
export async function adoptDatabase(source: string, target: string): Promise<void> {
  if (resolve(source) === resolve(target) || existsSync(target))
    throw new Error('Adoption target must be a new file; the original database must be retained');
  const original = new Database(source, { readonly: true, fileMustExist: true });
  try {
    await original.backup(target);
  } finally {
    original.close();
  }
  chmodSync(target, 0o600);
  const copy = new Database(target);
  try {
    copy.pragma('foreign_keys = ON');
    migrateLegacyAutomations(copy);
  } finally {
    copy.close();
  }
  const adopted = openDatabase(target);
  adopted.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , source, target] = process.argv;
  if (!source || !target)
    throw new Error(
      'Usage: tsx scripts/adoptDatabase.ts SOURCE COPY. Stop writers; back up secrets key, transcripts and media separately.',
    );
  await adoptDatabase(source, target);
  console.log(
    `Validated database copy: ${resolve(target)}. Original retained. Keep PI_BOT_SECRETS_KEY, transcripts and media with the backup.`,
  );
}
