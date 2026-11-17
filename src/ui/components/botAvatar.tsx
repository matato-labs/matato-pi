import type { Agent } from '../apiTypes.ts';

import { avatarColors, parseAvatar } from '../../shared/avatars.ts';

/** Use abstract artwork for both selected avatars and profiles with legacy initials. */
export function BotAvatar({
  agent,
  className = 'size-8',
}: {
  agent: Pick<Agent, 'name' | 'avatar_ref'>;
  className?: string;
}) {
  const avatar = parseAvatar(agent.avatar_ref);

  return (
    <span
      className={`inline-flex shrink-0 overflow-hidden rounded-md ${className}`}
      style={{ backgroundColor: avatar?.color.value ?? avatarColors[0]!.value }}
      aria-hidden="true"
    >
      <img src={`/avatars/${avatar?.pattern ?? 1}.svg`} alt="" className="size-full" />
    </span>
  );
}
