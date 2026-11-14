import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = join(process.env.HOME!, 'testCredentials.json');
const control = join(process.env.HOME!, 'testKeyringFailure.json');
const accesses = join(process.env.HOME!, 'testKeyringAccess.jsonl');

type Operation = 'probe' | 'get' | 'set' | 'delete';

function read(): Record<string, string> {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>) : {};
}

export class Entry {
  private readonly key: string;

  constructor(
    private readonly service: string,
    account: string,
    private readonly options?: { linux?: { store?: string } },
  ) {
    this.key = JSON.stringify([service, account]);
  }

  private access(operation: Operation): void {
    appendFileSync(
      accesses,
      JSON.stringify({ operation, store: this.options?.linux?.store }) + '\n',
    );
    if (!existsSync(control)) return;

    const failure = JSON.parse(readFileSync(control, 'utf8')) as {
      operation: Operation;
      message: string;
    };
    if (failure.operation === operation) throw new Error(failure.message);
  }

  getPassword(): string | null {
    this.access(this.service.endsWith(':availability') ? 'probe' : 'get');
    return read()[this.key] ?? null;
  }

  setPassword(value: string): void {
    this.access('set');
    const entries = read();
    entries[this.key] = value;
    writeFileSync(file, JSON.stringify(entries), { mode: 0o600 });
  }

  deleteCredential(): boolean {
    this.access('delete');
    const entries = read();
    const existed = Object.hasOwn(entries, this.key);
    delete entries[this.key];
    writeFileSync(file, JSON.stringify(entries), { mode: 0o600 });
    return existed;
  }
}
