import { ArrowLeft, Globe2, Maximize2, Minimize2, PanelRight, X } from 'lucide-react';

import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { flushSync } from 'react-dom';

import type { useWorkspace } from '../hooks/useWorkspace.ts';

import { Action, SidebarActionsContext } from './actions.tsx';
import { BrowserPanel } from './browserPanel.tsx';
import { ContextSidebar } from './contextSidebar.tsx';
import { DetailsResize } from './detailsResize.tsx';

type State = ReturnType<typeof useWorkspace>;
type Width = { value: number; set: Dispatch<SetStateAction<number>> };

function UtilityTabs({ state }: { state: State }) {
  const utility = state.utility;
  const show = (tab: 'browser' | 'details') => {
    if (tab === utility.tab) return;
    flushSync(() => utility.show(tab));
    document.getElementById(`utility-${tab}-tab`)?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label="Workspace tools"
      className="flex gap-1"
      onKeyDown={(event) => {
        if (
          !(event.target instanceof HTMLElement) ||
          event.target.getAttribute('role') !== 'tab' ||
          !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
        )
          return;
        event.preventDefault();
        const tab =
          event.key === 'Home'
            ? 'browser'
            : event.key === 'End'
              ? 'details'
              : utility.tab === 'browser'
                ? 'details'
                : 'browser';
        show(tab);
      }}
    >
      <Action
        id="utility-browser-tab"
        role="tab"
        label="Browser"
        iconOnly={utility.tab === 'browser'}
        icon={Globe2}
        aria-selected={utility.tab === 'browser'}
        aria-controls="browser-panel"
        tabIndex={utility.tab === 'browser' ? 0 : -1}
        className="aria-selected:bg-base-content/5"
        onClick={() => show('browser')}
      />
      <Action
        id="utility-details-tab"
        role="tab"
        label="Details"
        iconOnly={utility.tab === 'browser'}
        icon={PanelRight}
        aria-selected={utility.tab === 'details'}
        aria-controls="context-sidebar"
        tabIndex={utility.tab === 'details' ? 0 : -1}
        className="aria-selected:bg-base-content/5"
        onClick={() => show('details')}
      />
    </div>
  );
}

function CloseUtility({ state }: { state: State }) {
  const browser = state.utility.tab === 'browser';

  return (
    <Action
      label={browser ? (state.narrow ? 'Return to chat' : 'Close browser') : 'Close bot details'}
      icon={browser && state.narrow ? ArrowLeft : X}
      iconOnly
      onClick={state.utility.close}
    />
  );
}

function UtilityHeader({ state, children }: { state: State; children?: ReactNode }) {
  const { utility } = state;
  const browser = utility.tab === 'browser';
  const expanded = browser && utility.expanded;

  return (
    <SidebarActionsContext value={true}>
      <header
        className={
          browser
            ? 'relative z-10 flex shrink-0 items-center justify-between border-b border-base-content/15'
            : 'flex min-h-16 shrink-0 items-center justify-between gap-1 px-3'
        }
      >
        <UtilityTabs state={state} />
        {children}
        <div className="flex gap-1">
          {browser && (
            <Action
              label={expanded ? 'Restore browser panel' : 'Expand browser'}
              icon={expanded ? Minimize2 : Maximize2}
              iconOnly
              className="max-[912px]:hidden"
              aria-pressed={expanded}
              onClick={utility.toggleExpanded}
            />
          )}
          <CloseUtility state={state} />
        </div>
      </header>
    </SidebarActionsContext>
  );
}

function UtilityBrowserContent({ state }: { state: State }) {
  const { browserOpen } = state.utility;

  if (browserOpen && state.id)
    return (
      <BrowserPanel
        key={state.id}
        sessionId={state.id}
        linkTarget={state.utility.linkTarget}
        renderHeader={(controls) => <UtilityHeader state={state}>{controls}</UtilityHeader>}
      />
    );

  return (
    <>
      <UtilityHeader state={state} />
      <section
        id="browser-panel"
        role="tabpanel"
        aria-labelledby="utility-browser-tab"
        hidden={!browserOpen}
      >
        {browserOpen && (
          <p className="p-4 text-sm text-muted">
            Select a bot, then ask this bot to browse a website.
          </p>
        )}
      </section>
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
      <UtilityBrowserContent state={state} />
      <ContextSidebar
        state={state}
        width={detailsWidth.value}
        onResize={detailsWidth.set}
        embedded
      />
    </aside>
  );
}
