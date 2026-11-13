import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = join(process.env.HOME!, 'testCredentials.json');

function read(): Record<string, string> {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>) : {};
}

export class Entry {
  private readonly key: string;

  constructor(service: string, account: string) {
    this.key = JSON.stringify([service, account]);
  }

  getPassword(): string | null {
    return read()[this.key] ?? null;
  }

  setPassword(value: string): void {
    const entries = read();
    entries[this.key] = value;
    writeFileSync(file, JSON.stringify(entries), { mode: 0o600 });
  }

  deleteCredential(): boolean {
    const entries = read();
    const existed = Object.hasOwn(entries, this.key);
    delete entries[this.key];
    writeFileSync(file, JSON.stringify(entries), { mode: 0o600 });
    return existed;
  }
}
