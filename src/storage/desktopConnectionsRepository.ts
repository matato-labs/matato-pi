import { eq } from 'drizzle-orm';

import type { ConnectionsRepository } from '../domain/desktopConnections/index.js';

import type { AppDatabase } from './database.js';
import { desktopConnections, desktopWorkspace } from './schema.js';

export function createDesktopConnectionsRepository({ db }: AppDatabase): ConnectionsRepository {
  return {
    read() {
      const row = db.select().from(desktopWorkspace).where(eq(desktopWorkspace.id, 1)).get();

      return {
        activeId: row?.activeId ?? 'local',
        remotes: db.select().from(desktopConnections).all(),
      };
    },
    write(value) {
      db.transaction((transaction) => {
        transaction
          .insert(desktopWorkspace)
          .values({ id: 1, activeId: value.activeId })
          .onConflictDoUpdate({
            target: desktopWorkspace.id,
            set: { activeId: value.activeId },
          })
          .run();
        transaction.delete(desktopConnections).run();
        if (value.remotes.length) {
          transaction.insert(desktopConnections).values(value.remotes).run();
        }
      });
    },
  };
}
