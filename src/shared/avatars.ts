// shortcut: built-in SVG patterns stand in for final artwork; replace public/avatars when ready.
export const avatarPatterns = [
  'Orbit',
  'Bloom',
  'Ripple',
  'Eclipse',
  'Prism',
  'Wave',
  'Pebble',
  'Spark',
  'Ribbon',
  'Mosaic',
  'Halo',
  'Arch',
];

export const avatarColors = [
  { name: 'Violet', value: '#7056b8' },
  { name: 'Blue', value: '#3268ad' },
  { name: 'Teal', value: '#217b80' },
  { name: 'Green', value: '#487347' },
  { name: 'Lime', value: '#76752e' },
  { name: 'Amber', value: '#a36b26' },
  { name: 'Orange', value: '#b65b37' },
  { name: 'Rose', value: '#b14e71' },
  { name: 'Pink', value: '#a94b95' },
  { name: 'Slate', value: '#586579' },
];

/** Decode only built-in avatar references; legacy initials remain valid stored data. */
export function parseAvatar(reference: string | null) {
  const match = /^abstract:(\d+):([a-z]+)$/.exec(reference ?? '');
  if (!match) return null;

  const pattern = Number(match[1]);
  const color = avatarColors.find((entry) => entry.name.toLowerCase() === match[2]);
  if (String(pattern) !== match[1] || pattern < 1 || pattern > avatarPatterns.length || !color)
    return null;

  return { pattern, color };
}

export function isValidAvatarReference(reference: string | null): boolean {
  return !reference || !!parseAvatar(reference) || /^[\p{L}\p{N}]{1,3}$/u.test(reference);
}

export function avatarReference(pattern: number, color: string): string {
  return `abstract:${pattern}:${color.toLowerCase()}`;
}
