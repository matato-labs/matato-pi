export const avatarNames = [
  'Fluffy bird',
  'Horned monster',
  'Long-eared bird',
  'Goggles bird',
  'Flower bird',
  'Leafy bird',
  'Glasses bird',
  'Cloud ram',
  'Wizard bird',
  'Tufted bird',
];

export const avatarColors = [
  { name: 'Original', value: 'original', hex: null },
  { name: 'Violet', value: 'violet', hex: '#a277c7' },
  { name: 'Blue', value: 'blue', hex: '#5a9ed9' },
  { name: 'Teal', value: 'teal', hex: '#38aeb3' },
  { name: 'Green', value: 'green', hex: '#78ac45' },
  { name: 'Lime', value: 'lime', hex: '#bbc94b' },
  { name: 'Amber', value: 'amber', hex: '#edb43c' },
  { name: 'Orange', value: 'orange', hex: '#ef8946' },
  { name: 'Rose', value: 'rose', hex: '#df6087' },
  { name: 'Pink', value: 'pink', hex: '#ea86aa' },
  { name: 'Slate', value: 'slate', hex: '#7f8b9d' },
];

function avatarSlot(id: number, legacy: boolean): number | null {
  if (id > (legacy ? 12 : avatarNames.length)) return null;

  // Retired outline slots map to the first two characters without changing stored data.
  return id > avatarNames.length ? id - 10 : id;
}

/** Preserve saved image, placeholder, and retired outline selections. */
export function parseAvatar(reference: string | null) {
  const match = /^(image|abstract):([1-9]\d?)(?::([a-z]+))?$/.exec(reference ?? '');
  if (!match) return null;

  const [, kind, value, color = 'original'] = match;
  const legacy = kind === 'abstract' || !match[3];
  const avatar = avatarSlot(Number(value), legacy);
  if (!avatar) return null;
  if (kind === 'abstract' && color === 'original') return null;
  if (!avatarColors.some((entry) => entry.value === color)) return null;

  return { avatar, color };
}

export function isValidAvatarReference(reference: string | null): boolean {
  return !reference || !!parseAvatar(reference) || /^[\p{L}\p{N}]{1,3}$/u.test(reference);
}

export function avatarReference(avatar: number, color = 'original'): string {
  return `image:${avatar}${color === 'original' ? '' : `:${color}`}`;
}
