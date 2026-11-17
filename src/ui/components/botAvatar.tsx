import type { Agent } from '../apiTypes.ts';

import { parseAvatar } from '../../shared/avatars.ts';

/** Use the supplied artwork for selected avatars and legacy profiles. */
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
      className={`inline-flex shrink-0 overflow-hidden rounded-md bg-white ${className}`}
      aria-hidden="true"
    >
      <img src={`/avatars/${avatar ?? 1}.webp`} alt="" className="size-full object-contain" />
    </span>
  );
}
