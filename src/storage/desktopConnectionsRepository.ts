import { eq } from 'drizzle-orm';

import type { ConnectionsRepository } from '../domain/desktopConnections/index.js';

import type { AppDatabase } from './database.js';
import { desktopWorkspace } from './schema.js';

export function createDesktopConnectionsRepository({ db }: AppDatabase): ConnectionsRepository {
  return {
    read() {
      const row = db.select().from(desktopWorkspace).where(eq(desktopWorkspace.id, 1)).get();

      return row
        ? { activeId: row.activeId, remotes: row.remotes }
        : { activeId: 'local', remotes: [] };
    },
    write(value) {
      db.insert(desktopWorkspace)
        .values({ id: 1, ...value })
        .onConflictDoUpdate({ target: desktopWorkspace.id, set: value })
        .run();
    },
  };
}
