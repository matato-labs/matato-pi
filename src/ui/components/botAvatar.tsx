import type { Agent } from '../apiTypes.ts';

import { avatarColors, parseAvatar } from '../../shared/avatars.ts';

/** Recolor only the body mask, preserving the supplied character's facial details. */
export function BotAvatar({
  agent,
  className = 'size-8',
}: {
  agent: Pick<Agent, 'name' | 'avatar_ref'>;
  className?: string;
}) {
  const selected = parseAvatar(agent.avatar_ref);
  const avatar = selected?.avatar ?? 1;
  const color = avatarColors.find((entry) => entry.value === selected?.color);

  return (
    <span
      className={`relative isolate inline-flex shrink-0 overflow-hidden rounded-md ${className}`}
      aria-hidden="true"
    >
      <img src={`/avatars/${avatar}.webp`} alt="" className="size-full object-contain" />
      {color?.hex && (
        <span
          className="pointer-events-none absolute inset-0 mix-blend-color"
          style={{
            backgroundColor: color.hex,
            maskImage: `url(/avatars/${avatar}Mask.webp)`,
            maskSize: '100% 100%',
            maskRepeat: 'no-repeat',
          }}
        />
      )}
    </span>
  );
}
