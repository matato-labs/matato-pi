import { TextDecoder } from 'node:util';

/** Only LF delimits records: Unicode separators belong to JSON strings. */
export class JsonlFramer {
  private readonly decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
  private buffer = '';
  private bufferedBytes = 0;

  /**
   * Create an incremental UTF-8 JSONL framer.
   * @param maxBytes - Maximum byte length of a protocol record.
   */
  constructor(private readonly maxBytes = 16_777_216) {}

  /**
   * Decode a chunk and emit its complete LF-delimited records.
   * @param chunk - Next bytes from the protocol stream.
   * @returns Complete records without LF or a trailing CR.
   * @throws If UTF-8 is invalid or a record exceeds the byte budget.
   */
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

  /**
   * Finish UTF-8 decoding and consume the remaining partial record.
   * @returns The final record, or an empty array when none remains.
   * @throws If the stream ends with invalid UTF-8.
   */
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
