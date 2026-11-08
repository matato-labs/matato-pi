import { eq, ne, notInArray, or } from 'drizzle-orm';

import type { ConnectionsRepository } from '../domain/desktopConnections/index.ts';

import type { AppDatabase } from './database.ts';
import { desktopConnections, desktopWorkspace } from './schema.ts';

export function createDesktopConnectionsRepository({ db }: AppDatabase): ConnectionsRepository {
  return {
    read() {
      const row = db.select().from(desktopWorkspace).where(eq(desktopWorkspace.id, 1)).get();

      return {
        activeId: row?.activeId ?? 'local',
        remotes: db
          .select({
            id: desktopConnections.id,
            name: desktopConnections.name,
            origin: desktopConnections.origin,
          })
          .from(desktopConnections)
          .all(),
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
        const now = new Date().toISOString();
        const ids = value.remotes.map((remote) => remote.id);
        transaction
          .delete(desktopConnections)
          .where(ids.length ? notInArray(desktopConnections.id, ids) : undefined)
          .run();
        for (const remote of value.remotes) {
          transaction
            .insert(desktopConnections)
            .values({ ...remote, created_at: now, updated_at: now })
            .onConflictDoUpdate({
              target: desktopConnections.id,
              set: { name: remote.name, origin: remote.origin, updated_at: now },
              setWhere: or(
                ne(desktopConnections.name, remote.name),
                ne(desktopConnections.origin, remote.origin),
              ),
            })
            .run();
        }
      });
    },
  };
}
