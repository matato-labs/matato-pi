/** Ecto SQLite datetimes are UTC despite omitting the zone marker. */
export function channelTime(value: string): number {
  return Date.parse(value.includes(' ') ? `${value.replace(' ', 'T')}Z` : value);
}
export function channelTimestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').replace('Z', '000');
}
