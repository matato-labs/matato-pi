import { redactDiagnostics, type ChildEnvironment } from './environment.ts';

const budget = 8192;

/** Only complete, redacted lines enter the retained tail. */
export class PiDiagnostics {
  private pending = Buffer.alloc(0);
  private overflow = false;
  private tail = '';
  private bearerPending = false;

  /**
   * Create a bounded diagnostic tail that masks credentials from the child environment.
   * @param environment - Child variables whose secret values must be redacted.
   */
  constructor(private readonly environment: ChildEnvironment) {}

  /**
   * Buffer stderr bytes and retain only complete, redacted lines.
   * @param chunk - Next stderr bytes, including partial lines.
   * @returns Nothing.
   */
  push(chunk: Buffer): void {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline === -1 ? chunk.length : newline;
      this.append(chunk.subarray(offset, end));
      if (newline !== -1) this.flush();
      offset = end + 1;
    }
  }

  /**
   * Flush the final partial line and read the retained diagnostic tail.
   * @returns Trimmed, redacted diagnostics within the byte budget.
   */
  finish(): string {
    if (this.pending.length || this.overflow) this.flush();
    return this.tail.trim();
  }

  private append(part: Buffer): void {
    if (this.overflow) return;
    if (this.pending.length + part.length > budget) {
      this.pending = Buffer.alloc(0);
      this.overflow = true;
      return;
    }
    this.pending = Buffer.concat([this.pending, part]);
  }

  private flush(): void {
    // Never keep a raw prefix/suffix of an oversized line: it may cut through a credential.
    const line = this.overflow
      ? '[overlong diagnostic line omitted]'
      : this.redactLine(this.pending.toString('utf8'));
    if (this.overflow) this.bearerPending = true;
    this.tail = Buffer.from(`${this.tail}${line}\n`).subarray(-budget).toString('utf8');
    this.pending = Buffer.alloc(0);
    this.overflow = false;
  }

  private redactLine(line: string): string {
    const redacted = redactDiagnostics(line, this.environment);
    const text = this.bearerPending ? redacted.replace(/^(\s*)\S+/, '$1[redacted]') : redacted;
    this.bearerPending = /Bearer\s*$/i.test(line) || (this.bearerPending && /^\s*$/.test(line));
    return text;
  }
}
