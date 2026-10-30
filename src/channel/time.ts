export function channelTime(value: string): number {
  return Date.parse(value);
}
export function channelTimestamp(date: Date): string {
  return date.toISOString();
}
