import { TextDecoder } from 'node:util';

/** Only LF delimits records: Unicode separators belong to JSON strings. */
export class JsonlFramer {
  private readonly decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
  private buffer = '';
  private bufferedBytes = 0;
  constructor(private readonly maxBytes = 16_777_216) {}
  push(chunk: Buffer): Array<string> {
    const text = this.buffer + this.decode(chunk);
    const records = text.split('\n');
    this.buffer = records.pop()!;
    const newline = chunk.lastIndexOf(10);
    this.bufferedBytes =
      newline < 0 ? this.bufferedBytes + chunk.length : chunk.length - newline - 1;
    if (
      this.bufferedBytes > this.maxBytes ||
      records.some((record) => Buffer.byteLength(record) > this.maxBytes)
    )
      throw new Error('Pi emitted an overlong protocol record');
    return records.map(stripCr);
  }
  finish(): Array<string> {
    const record = this.buffer + this.decode();
    this.buffer = '';
    this.bufferedBytes = 0;
    return record ? [stripCr(record)] : [];
  }
  private decode(chunk?: Buffer): string {
    try {
      return this.decoder.decode(chunk, { stream: chunk !== undefined });
    } catch {
      throw new Error('Pi emitted invalid UTF-8');
    }
  }
}

function stripCr(record: string): string {
  return record.endsWith('\r') ? record.slice(0, -1) : record;
}
