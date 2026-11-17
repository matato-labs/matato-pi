export const avatarNames = [
  'Teal',
  'Red',
  'Lavender',
  'Yellow glasses',
  'Pink flower',
  'Green sprout',
  'Blue glasses',
  'Cream ram',
  'Purple wizard',
  'Orange',
  'Teal outline',
  'Red outline',
];

/** Keep placeholder selections compatible with the final image catalog. */
export function parseAvatar(reference: string | null): number | null {
  const match =
    /^(?:image:(\d+)|abstract:(\d+):(violet|blue|teal|green|lime|amber|orange|rose|pink|slate))$/.exec(
      reference ?? '',
    );
  if (!match) return null;

  const value = match[1] ?? match[2];
  const avatar = Number(value);
  return String(avatar) === value && avatar >= 1 && avatar <= avatarNames.length ? avatar : null;
}

export function isValidAvatarReference(reference: string | null): boolean {
  return !reference || !!parseAvatar(reference) || /^[\p{L}\p{N}]{1,3}$/u.test(reference);
}

export function avatarReference(avatar: number): string {
  return `image:${avatar}`;
}
