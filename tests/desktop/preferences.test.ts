import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { expect, it } from 'vitest';

import { DesktopPreferences } from '../../src/desktop/preferences.ts';

it('imports validated saved servers from the selected legacy database without changing the original', async (ctx) => {
  const profile = mkdtempSync(join(tmpdir(), 'matato-legacy-'));
  ctx.onTestFinished(() => rmSync(profile, { recursive: true, force: true }));
  const dbPath = join(profile, 'matato-pi.sqlite3');
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec(readFileSync('src/storage/migrations/0003_desktop_workspace.sql', 'utf8'));
  sqlite.exec(
    "insert into desktop_workspace (id, active_id) values (1, 'office'); insert into desktop_connections values ('office', 'Office', 'https://office.example', '', '')",
  );
  sqlite.close();
  const original = readFileSync(dbPath);
  const registry = new DesktopPreferences(profile);
  registry.folders = { data: profile, pi: join(profile, 'pi') };

  await registry.importLegacy();
  const reopened = new DesktopPreferences(profile);
  expect(await reopened.connections.load()).toEqual({
    activeId: 'office',
    remotes: [{ id: 'office', name: 'Office', origin: 'https://office.example' }],
  });
  await expect(reopened.importLegacy()).rejects.toThrow(/empty saved connection/);
  expect(readFileSync(dbPath)).toEqual(original);
});
