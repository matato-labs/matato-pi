import { PanelRightClose, X } from 'lucide-react';

import type { Dispatch, ReactNode, SetStateAction } from 'react';

import type { useWorkspace } from '../hooks/useWorkspace.ts';

import { Action, SidebarActionsContext } from './actions.tsx';
import { BrowserPanel } from './browserPanel.tsx';
import { ContextSidebar } from './contextSidebar.tsx';
import { DetailsResize } from './detailsResize.tsx';

type State = ReturnType<typeof useWorkspace>;
type Width = { value: number; set: Dispatch<SetStateAction<number>> };

function BrowserHeader({ state, children }: { state: State; children?: ReactNode }) {
  return (
    <header className="flex shrink-0 items-center justify-end border-b border-base-content/15">
      <SidebarActionsContext value={true}>
        {children}
        <Action
          id="hide-browser-button"
          label="Hide browser"
          icon={PanelRightClose}
          iconOnly
          onClick={state.utility.close}
        />
      </SidebarActionsContext>
    </header>
  );
}

function UtilityBrowserContent({ state }: { state: State }) {
  if (!state.utility.browserOpen) return null;

  if (state.id)
    return (
      <BrowserPanel
        key={state.id}
        sessionId={state.id}
        linkTarget={state.utility.linkTarget}
        openLink={state.utility.openLink}
        linkError={state.utility.linkError}
        renderHeader={(controls) => <BrowserHeader state={state}>{controls}</BrowserHeader>}
      />
    );

  return (
    <>
      <BrowserHeader state={state} />
      <p className="p-4 text-sm text-muted">Select a bot, then ask this bot to browse a website.</p>
    </>
  );
}

export function UtilityPanel({
  state,
  detailsWidth,
  browserWidth,
}: {
  state: State;
  detailsWidth: Width;
  browserWidth: Width;
}) {
  const { utility } = state;
  const browser = utility.tab === 'browser';
  const expanded = browser && utility.expanded;
  const width = browser ? browserWidth : detailsWidth;

  return (
    <aside
      id="utility-panel"
      aria-label={browser ? 'Browser' : 'Bot details'}
      data-open={utility.open}
      data-expanded={expanded}
      data-browser={browser}
      className="relative col-start-3 row-start-1 flex min-h-0 min-w-0 flex-col border-l border-base-content/15 bg-base-100 data-[open=false]:hidden data-[expanded=true]:fixed data-[expanded=true]:inset-0 data-[expanded=true]:z-30 max-[900px]:fixed max-[900px]:inset-y-0 max-[900px]:right-0 max-[900px]:z-30 max-[900px]:data-[browser=false]:w-[min(20rem,calc(100vw-3rem))] data-[expanded=true]:w-full data-[expanded=true]:border-l-0"
    >
      {!expanded && (
        <DetailsResize
          variant={browser ? 'browser' : 'details'}
          width={width.value}
          onResize={width.set}
        />
      )}
      {browser ? (
        <UtilityBrowserContent state={state} />
      ) : (
        <header
          data-desktop={Boolean(window.desktop)}
          className="flex min-h-16 shrink-0 items-center justify-between px-3 min-[900px]:data-[desktop=true]:pr-12"
        >
          <h2 className="text-xs font-semibold text-muted">Bot details</h2>
          <Action label="Close bot details" icon={X} iconOnly onClick={utility.close} />
        </header>
      )}
      <ContextSidebar
        state={state}
        width={detailsWidth.value}
        onResize={detailsWidth.set}
        embedded
      />
    </aside>
  );
}
