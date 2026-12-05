import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { RemoteConnections } from '../domain/desktopConnections/index.ts';
import type { MountFolders, RemotePreferences } from '../shared/desktop.ts';

function saveFile(file: string, value: RemotePreferences | MountFolders) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}`;
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  renameSync(temp, file);
}

export class DesktopPreferences {
  private readonly connectionsFile: string;
  private readonly foldersFile: string;
  readonly connections: RemoteConnections;

  constructor(directory: string) {
    this.connectionsFile = join(directory, 'connections.json');
    this.foldersFile = join(directory, 'mountFolders.json');
    this.connections = new RemoteConnections({
      read: () => {
        if (existsSync(this.connectionsFile))
          return JSON.parse(readFileSync(this.connectionsFile, 'utf8'));
        const legacy = join(directory, 'remoteConnections.json');
        if (!existsSync(legacy)) return { activeId: 'local', remotes: [] };
        const value = JSON.parse(readFileSync(legacy, 'utf8'));
        if (value.version !== 1) throw new Error('Unsupported connection file.');
        return { activeId: value.activeId, remotes: value.remotes };
      },
      write: (value) => saveFile(this.connectionsFile, value),
    });
  }

  get folders(): MountFolders {
    if (!existsSync(this.foldersFile)) {
      const root = join(homedir(), '.local', 'share', 'matato-pi');
      return { data: join(root, 'data'), pi: join(root, 'pi') };
    }
    const value = JSON.parse(readFileSync(this.foldersFile, 'utf8'));
    if (!isAbsolute(value.data) || !isAbsolute(value.pi)) throw new Error('Invalid mount folders.');
    return { data: value.data, pi: value.pi };
  }

  availableFolders(): MountFolders | null {
    try {
      return this.folders;
    } catch {
      return null;
    }
  }

  set folders(value: MountFolders) {
    saveFile(this.foldersFile, value);
  }

  async importLegacy() {
    if (this.connections.value.remotes.length)
      throw new Error('Import requires an empty saved connection list.');
    const { legacyDesktopPreferences } = await import('../storage/legacyDesktopPreferences.ts');
    const value = await legacyDesktopPreferences(join(this.folders.data, 'matato-pi.sqlite3'));
    // Apply the same HTTPS, ID, and uniqueness checks as a newly saved connection.
    const imported = new RemoteConnections({ read: () => value, write: () => {} });
    saveFile(this.connectionsFile, await imported.load());
    await this.connections.load();
  }
}
