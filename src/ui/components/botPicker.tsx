import { useLayoutEffect, useRef } from 'react';

import type { Agent } from '../apiTypes.ts';

import { BotRole } from './botRole.tsx';
import { BotAvatar } from './botAvatar.tsx';

export function matchingBots(bots: Array<Agent>, query: string) {
  const term = query.trim().toLowerCase();
  return bots.filter((bot) => bot.name.toLowerCase().includes(term));
}

export function botOptionId(id: string, bot: Agent) {
  return `${id}-${bot.id}`;
}

export function BotPicker({
  id,
  label,
  bots,
  index,
  select,
  empty = 'No bots match.',
  className = '',
}: {
  id: string;
  label: string;
  bots: Array<Agent>;
  index: number;
  select: (bot: Agent) => void;
  empty?: string;
  className?: string;
}) {
  const active = useRef<HTMLDivElement>(null);
  const selected = bots[index]?.id;

  useLayoutEffect(() => {
    active.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  return (
    <div
      id={id}
      role="listbox"
      aria-label={label}
      className={`max-h-[min(18rem,calc(var(--workspace-height,100dvh)*0.35))] overflow-y-auto rounded-xl bg-base-100 p-1 ${className}`}
    >
      {bots.map((bot) => (
        <div
          key={bot.id}
          id={botOptionId(id, bot)}
          ref={bot.id === selected ? active : undefined}
          role="option"
          aria-selected={bot.id === selected}
          className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 hover:bg-base-200 aria-selected:bg-base-200"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => select(bot)}
        >
          <BotAvatar agent={bot} />
          <span className="min-w-0 flex-1 truncate">
            {bot.name}
            <BotRole role={bot.role} />
          </span>
          {bot.archived_at && <span className="text-xs text-muted">Archived</span>}
        </div>
      ))}
      {!bots.length && (
        <p role="status" className="px-3 py-2 text-muted">
          {empty}
        </p>
      )}
    </div>
  );
}
