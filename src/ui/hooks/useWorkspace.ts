import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, type Agent, type Automation, type SessionPage, type SessionRecord } from '../api.js';
import { useAction } from '../components/common.js';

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
function useConversations(selectedId: number | null, revision: number, archived = false, enabled = true) {
  const [result, setResult] = useState<SessionPage | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => {
    setSearch('');
    setPage(1);
  }, [selectedId]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let request = 0;
    setResult(null);
    setError('');
    const load = async () => {
      const number = ++request;
      try {
        const result = await api.sessions({ agentId: selectedId, search, archived, page }, controller.signal);
        if (!controller.signal.aborted && number === request) setResult(result);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load sessions.');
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
  }, [selectedId, search, archived, page, revision, enabled]);
  return {
    result,
    error,
    search,
    archived,
    page,
    setPage,
    searchFor: (text: string) => {
      setSearch(text);
      setPage(1);
    },
  };
}
function usePanels() {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [wide, setWide] = useState(window.innerWidth >= 1024);
  const [detailsOpen, setDetailsOpen] = useState(wide);
  const closeMenu = () => {
    setMenuOpen(false);
    document.getElementById('mobile-menu-button')?.focus();
  };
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
      toggle: () => {
        setMenuOpen((open) => !open);
        if (window.innerWidth < 1024) setDetailsOpen(false);
      },
    },
    details: {
      open: detailsOpen,
      close: closeDetails,
      toggle: () => {
        setDetailsOpen((open) => !open);
        setMenuOpen(false);
      },
    },
  };
}
export function useWorkspace() {
  const { id } = useParams();
  const [query] = useSearchParams();
  const navigate = useNavigate();
  const [record, setRecord] = useState<SessionRecord | null>(null);
  const [revision, setRevision] = useState(0);
  const requestedAgent = Number(query.get('agent')) || null;
  const selectedId = id && record?.id === id ? record.agent_id : requestedAgent;
  const catalog = useCatalog(revision);
  const conversations = useConversations(selectedId, revision);
  const [archivesOpen, setArchivesOpen] = useState(false);
  const archivedConversations = useConversations(selectedId, revision, true, archivesOpen);
  useEffect(() => setArchivesOpen(false), [selectedId]);
  const { drawer, details, narrow } = usePanels();
  const action = useAction();
  const selected = catalog.agents.find((agent) => agent.id === selectedId);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const onMetadata = useCallback((metadata: SessionRecord) => setRecord(metadata), []);
  const start = () =>
    void action.run(async () => {
      const { session } = await api.createSession(selectedId);
      refresh();
      navigate(`/sessions/${encodeURIComponent(session.id)}`);
    });
  const afterDelete = (sessionId: string) => {
    refresh();
    if (id === sessionId) navigate(selectedId ? `/?agent=${selectedId}` : '/');
  };
  return {
    id,
    selectedId,
    selected,
    catalog,
    conversations,
    archivedConversations,
    archivesOpen,
    setArchivesOpen,
    record,
    action,
    drawer,
    details,
    narrow,
    start,
    refresh,
    onMetadata,
    afterDelete,
  };
}
export type WorkspaceState = ReturnType<typeof useWorkspace>;
