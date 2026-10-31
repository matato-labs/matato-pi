import { useCallback, useEffect, useState } from 'react';

import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { api, type Agent, type Automation, type SessionPage, type SessionRecord } from '../api.js';

function useCatalog(revision: number) {
  const [agents, setAgents] = useState<Array<Agent>>([]);
  const [automations, setAutomations] = useState<Array<Automation>>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      Promise.all([api.agents(true), api.automations()])
        .then(([agents, automations]) => {
          if (cancelled) return;

          setAgents(agents.agents);
          setAutomations(automations.automations);
          setError('');
        })
        .catch((error: Error) => {
          if (!cancelled) setError(error.message);
        });
    void load();

    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [revision]);

  return { agents, automations, error };
}

function useConversations(selectedId: number | null, revision: number) {
  const [result, setResult] = useState<SessionPage | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => setSearch(''), [selectedId]);

  useEffect(() => {
    if (selectedId === null) return;

    const controller = new AbortController();
    let request = 0;
    setResult(null);
    setError('');

    const load = async () => {
      const number = ++request;

      try {
        const result = await api.sessions(
          { agentId: selectedId, search, archived: false, page: 1 },
          controller.signal,
        );

        if (!controller.signal.aborted && number === request) setResult(result);
      } catch (reason) {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : 'Could not load sessions.');
      }
    };
    void load();

    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);
    window.addEventListener('focus', load);

    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [selectedId, search, revision]);

  return {
    result,
    error,
    search,

    /**
     * Change the conversation search text and reload matching records.
     * @param value - Replacement search text or a state updater.
     * @returns Nothing.
     */
    searchFor: setSearch,
  };
}

function usePanels() {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [wide, setWide] = useState(window.innerWidth >= 1024);
  const [detailsOpen, setDetailsOpen] = useState(wide);

  /**
   * Close navigation and return focus to its trigger.
   * @returns Nothing.
   */
  const closeMenu = () => {
    setMenuOpen(false);
    document.getElementById('mobile-menu-button')?.focus();
  };

  /**
   * Close agent details and return focus to its trigger.
   * @returns Nothing.
   */
  const closeDetails = () => {
    setDetailsOpen(false);
    document.getElementById('details-button')?.focus();
  };

  useEffect(() => {
    setMenuOpen(false);

    if (window.innerWidth < 1024) setDetailsOpen(false);
  }, [location]);

  useEffect(() => {
    const resize = () => {
      const nextWide = window.innerWidth >= 1024;

      if (wide === nextWide) return;

      setWide(nextWide);
      setMenuOpen(false);
      setDetailsOpen(nextWide);
    };
    window.addEventListener('resize', resize);

    return () => window.removeEventListener('resize', resize);
  }, [wide]);

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;

      if (menuOpen) closeMenu();
      else if (detailsOpen) closeDetails();
    };
    document.addEventListener('keydown', close);

    return () => document.removeEventListener('keydown', close);
  }, [menuOpen, detailsOpen]);

  return {
    narrow: !wide,
    drawer: {
      open: menuOpen,
      close: closeMenu,

      /**
       * Toggle navigation and hide details on narrow screens.
       * @returns Nothing.
       */
      toggle: () => {
        setMenuOpen((open) => !open);

        if (window.innerWidth < 1024) setDetailsOpen(false);
      },
    },
    details: {
      open: detailsOpen,
      close: closeDetails,

      /**
       * Toggle details and close navigation.
       * @returns Nothing.
       */
      toggle: () => {
        setDetailsOpen((open) => !open);
        setMenuOpen(false);
      },
    },
  };
}

/**
 * Coordinate route selection, polled catalogs, canonical conversations, and panels.
 * @returns Workspace records, loading feedback, refresh and metadata callbacks,
 * and responsive drawer and details controls.
 */
export function useWorkspace() {
  const { id } = useParams();
  const [query] = useSearchParams();
  const navigate = useNavigate();
  const [record, setRecord] = useState<SessionRecord | null>(null);
  const [revision, setRevision] = useState(0);
  const requestedAgent = Number(query.get('agent')) || null;
  const catalog = useCatalog(revision);
  const defaultAgent = catalog.agents.find((agent) => !agent.archived_at) ?? catalog.agents[0];
  const selectedId = id
    ? record?.id === id
      ? record.agent_id
      : null
    : (requestedAgent ?? defaultAgent?.id ?? null);
  const conversations = useConversations(selectedId, revision);
  const { drawer, details, narrow } = usePanels();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const selected = catalog.agents.find((agent) => agent.id === selectedId);

  /**
   * Reload agent, automation, and conversation lists, retrying session creation if needed.
   * @returns Nothing.
   */
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  /**
   * Record session metadata received from the active conversation.
   * @param metadata - Latest conversation metadata.
   * @returns Nothing.
   */
  const onMetadata = useCallback((metadata: SessionRecord) => setRecord(metadata), []);

  useEffect(() => {
    if (id || !selectedId) return;

    let cancelled = false;
    setOpening(true);
    setError('');
    api
      .createSession(selectedId)
      .then(({ session }) => {
        if (cancelled) return;

        setRecord(session);
        navigate(`/sessions/${encodeURIComponent(session.id)}`, { replace: true });
      })
      .catch((error: Error) => {
        if (!cancelled) setError(error.message);
      })
      .finally(() => {
        if (!cancelled) setOpening(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, selectedId, revision, navigate]);

  return {
    id,
    selectedId,
    selected,
    catalog,
    conversations,
    record,
    opening,
    error,
    drawer,
    details,
    narrow,
    refresh,
    onMetadata,
  };
}

export type WorkspaceState = ReturnType<typeof useWorkspace>;
