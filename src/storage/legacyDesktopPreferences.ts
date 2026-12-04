import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/sqlite-proxy';

import type { RemotePreferences } from '../shared/desktop.ts';
import { desktopConnections, desktopWorkspace } from './schema.ts';

/** Read just the desktop preferences. Never migrate, create, or write a legacy database. */
export async function legacyDesktopPreferences(path: string): Promise<RemotePreferences> {
  const { DatabaseSync } = await import('node:sqlite');
  const connection = new DatabaseSync(path, { readOnly: true });

  try {
    const db = drizzle(async (query, params) => {
      const statement = connection.prepare(query);
      statement.setReturnArrays(true);
      return { rows: statement.all(...params) };
    });
    const [active] = await db
      .select({ id: desktopWorkspace.activeId })
      .from(desktopWorkspace)
      .where(eq(desktopWorkspace.id, 1));
    const { id, name, origin } = desktopConnections;
    const remotes = await db.select({ id, name, origin }).from(desktopConnections).limit(51);
    return { activeId: active?.id ?? 'local', remotes };
  } finally {
    connection.close();
  }
}
