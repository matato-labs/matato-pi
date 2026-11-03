import { useCallback, useEffect, useState } from 'react';

import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { api, type Agent, type BotGroup, type Automation, type SessionRecord } from '../api.js';

function useCatalog(revision: number) {
  const [agents, setAgents] = useState<Array<Agent>>([]);
  const [groups, setGroups] = useState<Array<BotGroup>>([]);
  const [automations, setAutomations] = useState<Array<Automation>>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      Promise.all([api.agents(true), api.automations(), api.botGroups()])
        .then(([agents, automations, groups]) => {
          if (cancelled) return;

          setAgents(agents.agents);
          setGroups(groups.groups);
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

  return { agents, automations, groups, error };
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

function directAgentId(
  id: string | undefined,
  record: SessionRecord | null,
  requested: number | null,
  fallback: Agent | undefined,
): number | null {
  if (id) return record?.id === id ? record.agent_id : null;

  return requested ?? fallback?.id ?? null;
}

/**
 * Coordinate route selection, polled catalogs, canonical conversations, and panels.
 * @returns Workspace records, loading feedback, refresh and metadata callbacks,
 * and responsive drawer and details controls.
 */
export function useWorkspace() {
  const { id: routeId } = useParams();
  const { pathname } = useLocation();
  const inGroups = pathname === '/groups' || pathname.startsWith('/groups/');
  const id = inGroups ? undefined : routeId;
  const groupId = inGroups && pathname !== '/groups/new' ? routeId : undefined;
  const [query] = useSearchParams();
  const navigate = useNavigate();
  const [record, setRecord] = useState<SessionRecord | null>(null);
  const [revision, setRevision] = useState(0);
  const requestedAgent = Number(query.get('agent')) || null;
  const catalog = useCatalog(revision);
  const defaultAgent = catalog.agents.find((agent) => !agent.archived_at) ?? catalog.agents[0];
  const selectedId = inGroups ? null : directAgentId(id, record, requestedAgent, defaultAgent);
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
    inGroups,
    groupId,
    creatingGroup: pathname === '/groups/new',
    selectedId,
    selected,
    catalog,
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
