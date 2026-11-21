import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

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

export function useWorkspacePanels(sessionId?: string) {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [wide, setWide] = useState(window.innerWidth >= 900);
  const [open, setOpen] = useState(wide);
  const [tab, setTab] = useState<'browser' | 'details'>('details');
  const [compactBrowser, setCompactBrowser] = useState(window.innerWidth < 912);
  const [automatic, setAutomatic] = useState(false);
  const dismissed = useRef(new Set<string>());
  const browserFocus = useRef<string>(undefined);
  const browserOpen = open && tab === 'browser';

  useLayoutEffect(() => {
    if (!browserFocus.current) return;
    document.getElementById(browserFocus.current)?.focus();
    browserFocus.current = undefined;
  }, [browserOpen]);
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
    if (browserOpen) {
      if (sessionId) dismissed.current.add(sessionId);
      browserFocus.current = 'browser-button';
    } else {
      document.getElementById('details-button')?.focus();
    }
    setOpen(false);
  };
  const show = (next: 'browser' | 'details') => {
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
      close: closeUtility,
      automatic,
      browserOpen,
      expanded: compactBrowser,
      openBrowser: () => {
        browserFocus.current = 'hide-browser-button';
        show('browser');
      },
    },
  };
}
