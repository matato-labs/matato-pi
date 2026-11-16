import { createContext, useContext, type ComponentProps, type Ref } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Link, type LinkProps } from 'react-router-dom';

import { ActionTooltip, useActionTooltip } from './actionTooltip.tsx';

export const SidebarActionsContext = createContext(false);

type ActionStyle = {
  label: string;
  icon: LucideIcon;
  appearance?: 'primary' | 'quiet' | 'danger';
  iconOnly?: boolean;
};

type ActionProps = Omit<ComponentProps<'button'>, 'children'> & ActionStyle;
type ActionLinkProps = Omit<LinkProps, 'children'> & ActionStyle & { ref?: Ref<HTMLAnchorElement> };

function classes(
  appearance: ActionStyle['appearance'],
  iconOnly: boolean,
  compact: boolean,
  className?: string,
) {
  const colors = {
    quiet: 'bg-transparent text-muted hover:bg-base-content/5 hover:text-base-content',
    primary: 'bg-base-200 text-base-content hover:bg-base-content/10',
    danger: 'bg-transparent text-error hover:bg-error/10',
  };
  return `inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50 ${iconOnly ? `w-11 p-0 ${compact ? 'shrink-0' : 'min-[900px]:[@media(pointer:coarse)]:w-auto min-[900px]:[@media(pointer:coarse)]:px-3'}` : 'px-3 py-2'} max-[900px]:w-11 max-[900px]:shrink-0 max-[900px]:p-0 ${colors[appearance ?? 'quiet']} ${className ?? ''}`;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === 'function') ref(value);
  else if (ref) ref.current = value;
}

function Content({ icon: Icon, label, iconOnly, compact }: ActionStyle & { compact: boolean }) {
  return (
    <>
      <Icon size={18} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
      <span
        aria-hidden="true"
        className={
          iconOnly
            ? compact
              ? 'hidden'
              : 'sr-only min-[900px]:[@media(pointer:coarse)]:not-sr-only'
            : 'max-[900px]:hidden'
        }
      >
        {label}
      </span>
    </>
  );
}

export function Action({
  label,
  icon,
  appearance,
  iconOnly,
  className,
  ref,
  type = 'button',
  disabled,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  onKeyDown,
  ...props
}: ActionProps) {
  const compact = useContext(SidebarActionsContext);
  iconOnly ??= compact;
  const tip = useActionTooltip(iconOnly && !compact, compact);
  const busy = props['aria-busy'] === true || props['aria-busy'] === 'true';

  return (
    <>
      <button
        {...props}
        ref={(node) => {
          tip.anchor.current = node;
          assignRef(ref, node);
        }}
        type={type}
        disabled={disabled || busy}
        aria-label={props['aria-label'] ?? label}
        className={classes(appearance, iconOnly, compact, className)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          tip.keyDown(event);
        }}
        onMouseEnter={(event) => {
          tip.enter();
          onMouseEnter?.(event);
        }}
        onMouseLeave={(event) => {
          tip.leave();
          onMouseLeave?.(event);
        }}
        onFocus={(event) => {
          tip.focus();
          onFocus?.(event);
        }}
        onBlur={(event) => {
          tip.blur();
          onBlur?.(event);
        }}
      >
        <Content icon={icon} label={label} iconOnly={iconOnly} compact={compact} />
      </button>
      {tip.open && tip.anchor.current && (
        <ActionTooltip
          anchor={tip.anchor.current}
          label={props['aria-label'] ?? label}
          onMouseEnter={tip.enter}
          onMouseLeave={tip.leave}
        />
      )}
    </>
  );
}

export function ActionLink({
  label,
  icon,
  appearance,
  iconOnly,
  className,
  ref,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  onClick,
  onKeyDown,
  ...props
}: ActionLinkProps) {
  const compact = useContext(SidebarActionsContext);
  iconOnly ??= compact;
  const tip = useActionTooltip(iconOnly && !compact, compact);
  const busy = props['aria-busy'] === true || props['aria-busy'] === 'true';

  return (
    <>
      <Link
        {...props}
        ref={(node) => {
          tip.anchor.current = node;
          assignRef(ref, node);
        }}
        aria-label={props['aria-label'] ?? label}
        aria-disabled={busy || props['aria-disabled']}
        className={classes(appearance, iconOnly, compact, className)}
        onClick={(event) => {
          if (busy || props['aria-disabled'] === true || props['aria-disabled'] === 'true') {
            event.preventDefault();
            return;
          }
          onClick?.(event);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          tip.keyDown(event);
        }}
        onMouseEnter={(event) => {
          tip.enter();
          onMouseEnter?.(event);
        }}
        onMouseLeave={(event) => {
          tip.leave();
          onMouseLeave?.(event);
        }}
        onFocus={(event) => {
          tip.focus();
          onFocus?.(event);
        }}
        onBlur={(event) => {
          tip.blur();
          onBlur?.(event);
        }}
      >
        <Content icon={icon} label={label} iconOnly={iconOnly} compact={compact} />
      </Link>
      {tip.open && tip.anchor.current && (
        <ActionTooltip
          anchor={tip.anchor.current}
          label={props['aria-label'] ?? label}
          onMouseEnter={tip.enter}
          onMouseLeave={tip.leave}
        />
      )}
    </>
  );
}
