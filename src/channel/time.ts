/**
 * Parses a channel timestamp.
 * @param value - Timestamp accepted by Date.parse.
 * @returns Milliseconds since the Unix epoch, or NaN for an invalid timestamp.
 */
export function channelTime(value: string): number {
  return Date.parse(value);
}

/**
 * Serializes a channel timestamp in UTC.
 * @param date - Date to serialize.
 * @returns ISO 8601 timestamp.
 * @throws {RangeError} If the date is invalid.
 */
export function channelTimestamp(date: Date): string {
  return date.toISOString();
}
