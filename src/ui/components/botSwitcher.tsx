import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Search } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { api } from '../api.ts';
import type { Agent } from '../apiTypes.ts';

import { BotPicker, botOptionId, matchingBots } from './botPicker.tsx';
import { useResource } from './common.tsx';

const listId = 'bot-switcher-list';
const loadBots = () => api.agents(true);

function SwitcherDialog({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const navigate = useNavigate();
  const { value, loading, error } = useResource(loadBots);
  const bots = matchingBots(value?.agents ?? [], query);
  const index = Math.min(cursor, Math.max(0, bots.length - 1));
  const selected = bots[index];

  useLayoutEffect(() => {
    const node = dialog.current!;
    const trigger = document.activeElement;
    node.showModal();
    input.current?.focus();

    return () => {
      node.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  const select = (bot: Agent) => {
    close();
    void navigate(`/?agent=${bot.id}`);
  };

  return (
    <dialog
      ref={dialog}
      aria-label="Switch bot"
      className="fixed inset-x-0 top-[15dvh] mx-auto w-[calc(100%-2rem)] max-w-md rounded-xl bg-base-100 text-base-content shadow-xl backdrop:bg-black/40"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="p-1.5">
        <div className="relative">
          <Search
            aria-hidden="true"
            size={16}
            className="pointer-events-none absolute top-3.5 left-3 text-muted"
          />
          <input
            ref={input}
            role="combobox"
            aria-label="Find a bot"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={selected && botOptionId(listId, selected)}
            placeholder="Find a bot…"
            className="w-full rounded-lg bg-base-200 py-2.5 pr-3 pl-9 focus-visible:bg-base-content/10 focus-visible:outline-none forced-colors:focus-visible:outline-solid"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setCursor(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !selected) return;

              if (event.key === 'Enter') {
                event.preventDefault();
                select(selected);
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                setCursor((index + step + bots.length) % bots.length);
              }
            }}
          />
        </div>
        <BotPicker
          id={listId}
          label="Bots"
          bots={bots}
          index={index}
          select={select}
          empty={loading ? 'Loading bots…' : error || 'No bots match.'}
        />
      </div>
    </dialog>
  );
}

export function BotSwitcher({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (disabled) return;

    const shortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'k'
      )
        return;

      event.preventDefault();
      setOpen(true);
    };

    window.addEventListener('keydown', shortcut);

    return () => window.removeEventListener('keydown', shortcut);
  }, [disabled]);

  return !disabled && open ? <SwitcherDialog close={() => setOpen(false)} /> : null;
}
