import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Sidebar tooltips must not consume Escape before the menu or drawer can close.
export function useActionTooltip(enabled: boolean, allowEscapePropagation = false) {
  const anchor = useRef<HTMLElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const leaveTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);
  const enter = () => {
    window.clearTimeout(leaveTimer.current);
    setHovered(true);
    setDismissed(false);
  };
  const leave = () => {
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(() => setHovered(false), 150);
  };
  const open =
    enabled && !window.matchMedia?.('(hover: none)').matches && !dismissed && (hovered || focused);

  useEffect(() => {
    if (!open) return;

    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.target === anchor.current) return;
      if (!allowEscapePropagation && !anchor.current?.closest('[data-action-menu-open="true"]'))
        event.stopPropagation();
      setDismissed(true);
    };
    document.addEventListener('keydown', dismiss, true);
    return () => document.removeEventListener('keydown', dismiss, true);
  }, [open, allowEscapePropagation]);

  return {
    anchor,
    open,
    enter,
    leave,
    focus: () => {
      setFocused(true);
      setDismissed(false);
    },
    blur: () => setFocused(false),
    keyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (!open || event.key !== 'Escape') return;
      if (!allowEscapePropagation && !anchor.current?.closest('[data-action-menu-open="true"]'))
        event.stopPropagation();
      setDismissed(true);
    },
  };
}

export function ActionTooltip({
  anchor,
  label,
  onMouseEnter,
  onMouseLeave,
}: {
  anchor: HTMLElement;
  label: string;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const tooltip = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    const reposition = () => {
      const target = anchor.getBoundingClientRect();
      const tip = tooltip.current?.getBoundingClientRect();
      if (!tip) return;
      const left = Math.max(
        4,
        Math.min(target.left + (target.width - tip.width) / 2, window.innerWidth - tip.width - 4),
      );
      const above = target.top - tip.height - 4;
      const top = Math.max(
        4,
        Math.min(above >= 4 ? above : target.bottom + 4, window.innerHeight - tip.height - 4),
      );
      setPosition({ left, top });
    };
    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [anchor, label]);

  return createPortal(
    <div
      ref={tooltip}
      role="tooltip"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="fixed z-50 max-w-[calc(100vw-0.5rem)] rounded-md bg-base-content px-2 py-1 text-xs font-medium text-base-100 shadow-lg"
      style={position}
    >
      {label}
    </div>,
    anchor.closest('[data-theme]') ?? document.body,
  );
}
