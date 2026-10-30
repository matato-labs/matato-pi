import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

for (const entry of ['server', 'desktop']) {
  test(`${entry} bundle applies packaged migrations from another working directory`, async () => {
    const root = mkdtempSync(join(process.cwd(), '.migrationTest-'));
    try {
      const migrations = join(root, 'storage/migrations');
      cpSync('src/storage/migrations', migrations, { recursive: true });
      const bundle = join(root, entry, 'database.mjs');
      await build({
        entryPoints: ['src/storage/database.ts'],
        outfile: bundle,
        bundle: true,
        packages: 'external',
        platform: 'node',
        format: 'esm',
      });
      const run = (script: string) =>
        execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8' });
      const open = `import { openDatabase } from ${JSON.stringify(bundle)}; const app = openDatabase('data.sqlite');`;
      run(`${open} app.sqlite.exec("INSERT INTO configuration VALUES ('keep','value','now','now')"); app.close();`);

      // Exercise a future incremental migration without changing the committed initial migration.
      const journalPath = join(migrations, 'meta/_journal.json');
      const journal: {
        entries: Array<{ idx: number; version: string; when: number; tag: string; breakpoints: boolean }>;
      } = JSON.parse(readFileSync(journalPath, 'utf8'));
      journal.entries.push({
        idx: 1,
        version: '6',
        when: journal.entries[0]!.when + 1,
        tag: '0001_next',
        breakpoints: true,
      });
      writeFileSync(journalPath, JSON.stringify(journal));
      writeFileSync(join(migrations, '0001_next.sql'), 'ALTER TABLE configuration ADD COLUMN extra TEXT;');
      const result = run(`${open}
        console.log(JSON.stringify({
          history: app.sqlite.prepare('SELECT count(*) AS count FROM __drizzle_migrations').get(),
          row: app.sqlite.prepare('SELECT value, extra FROM configuration').get()
        })); app.close();`);
      expect(JSON.parse(result)).toEqual({ history: { count: 2 }, row: { value: 'value', extra: null } });
      expect(
        run(
          `${open} console.log(app.sqlite.prepare('SELECT count(*) AS count FROM __drizzle_migrations').get().count); app.close();`,
        ).trim(),
      ).toBe('2');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
