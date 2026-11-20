import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import { useLocation } from 'react-router-dom';

import type { BrowserState } from '../../shared/browser.ts';

import { browserApi } from '../browserApi.ts';

function useBrowserDiscovery(
  sessionId: string | undefined,
  open: () => void,
  dismissed: RefObject<Set<string>>,
) {
  const seen = useRef(new Set<string>());

  useEffect(() => {
    if (!sessionId) return;
    const request = new AbortController();
    let pending = false;
    const acceptState = (state: BrowserState) => {
      if (
        request.signal.aborted ||
        document.hidden ||
        state.sessionId !== sessionId ||
        dismissed.current.has(sessionId)
      )
        return;
      if (state.status === 'not-started') return;
      seen.current.add(sessionId);
      if (['starting', 'watching'].includes(state.status)) open();
    };

    const load = async () => {
      if (
        document.hidden ||
        pending ||
        seen.current.has(sessionId) ||
        dismissed.current.has(sessionId)
      )
        return;
      pending = true;
      try {
        acceptState(await browserApi.state(sessionId, request.signal));
      } catch {
        // Discovery is passive; opening Browser exposes connection feedback.
      } finally {
        pending = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), 2000);
    return () => {
      request.abort();
      clearInterval(timer);
    };
  }, [sessionId, open, dismissed]);
}

function useEscape(
  closeMenu: () => void,
  closeUtility: () => void,
  menuOpen: boolean,
  open: boolean,
) {
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        document.querySelector('dialog[open]') ||
        (event.target instanceof Element && event.target.closest('[data-browser-input]'))
      )
        return;
      if (menuOpen) closeMenu();
      else if (open) closeUtility();
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [closeMenu, closeUtility, menuOpen, open]);
}

function useBrowserLink(sessionId: string | undefined) {
  const pending = useRef<AbortController | null>(null);
  const [error, setError] = useState<{ sessionId: string; message: string }>();

  useEffect(() => () => pending.current?.abort(), [sessionId]);

  return {
    error: error?.sessionId === sessionId ? error?.message : undefined,
    open: async (url: string, onOpened: (targetId: string) => void) => {
      if (!sessionId || (pending.current && !pending.current.signal.aborted)) return;
      const request = new AbortController();
      pending.current = request;
      setError(undefined);
      try {
        const { targetId } = await browserApi.openLink(sessionId, url, request.signal);
        if (!request.signal.aborted) onOpened(targetId);
      } catch {
        if (!request.signal.aborted)
          setError({ sessionId, message: 'Could not open the link in the side browser.' });
      } finally {
        if (pending.current === request) pending.current = null;
      }
    },
  };
}

export function useWorkspacePanels(sessionId?: string) {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [wide, setWide] = useState(window.innerWidth >= 900);
  const [open, setOpen] = useState(wide);
  const [tab, setTab] = useState<'browser' | 'details'>('details');
  const [expanded, setExpanded] = useState(false);
  const [compactBrowser, setCompactBrowser] = useState(window.innerWidth < 912);
  const [automatic, setAutomatic] = useState(false);
  const dismissed = useRef(new Set<string>());
  const [linkTarget, setLinkTarget] = useState<{ sessionId: string; targetId: string }>();
  const link = useBrowserLink(sessionId);
  const autoOpen = useCallback(() => {
    setTab('browser');
    setOpen(true);
    setAutomatic(true);
  }, []);
  useBrowserDiscovery(sessionId, autoOpen, dismissed);

  const closeMenu = () => {
    setMenuOpen(false);
    document.getElementById('mobile-menu-button')?.focus();
  };
  const closeUtility = () => {
    setLinkTarget(undefined);
    if (tab === 'browser' && sessionId) dismissed.current.add(sessionId);
    setOpen(false);
    document.getElementById(tab === 'browser' ? 'browser-button' : 'details-button')?.focus();
  };
  const show = (next: 'browser' | 'details', targetId?: string) => {
    setLinkTarget(sessionId && targetId ? { sessionId, targetId } : undefined);
    setTab(next);
    setOpen(true);
    setMenuOpen(false);
    setAutomatic(false);
  };

  useEffect(() => {
    setMenuOpen(false);
    if (window.innerWidth < 900) setOpen(false);
  }, [location]);

  useEffect(() => {
    const resize = () => {
      const nextWide = window.innerWidth >= 900;
      setCompactBrowser(window.innerWidth < 912);
      if (wide === nextWide) return;
      setWide(nextWide);
      setMenuOpen(false);
      setOpen(nextWide);
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [wide]);

  useEscape(closeMenu, closeUtility, menuOpen, open);

  return {
    narrow: !wide,
    drawer: {
      open: menuOpen,
      close: closeMenu,
      toggle: () => {
        setMenuOpen((value) => !value);
        if (!wide) setOpen(false);
      },
    },
    details: {
      open: open && tab === 'details',
      close: closeUtility,
      toggle: () => {
        if (open && tab === 'details') closeUtility();
        else show('details');
      },
    },
    utility: {
      open,
      tab,
      show,
      close: closeUtility,
      automatic,
      browserOpen: open && tab === 'browser',
      expanded: expanded || compactBrowser,
      toggleExpanded: () => setExpanded((value) => !value),
      openBrowser: () => show('browser'),
      openLink: (url: string) => void link.open(url, (targetId) => show('browser', targetId)),
      linkTarget: linkTarget?.sessionId === sessionId ? linkTarget?.targetId : undefined,
      linkError: link.error,
    },
  };
}
