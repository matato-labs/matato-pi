/** Run each API case in order so mutation and lifecycle checks keep their sequence. */
export async function checkMemoryCases<T>(
  values: ReadonlyArray<T>,
  check: (value: T) => Promise<void>,
): Promise<void> {
  for (const value of values) await check(value);
}
