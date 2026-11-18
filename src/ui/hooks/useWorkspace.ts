import { useCallback, useEffect, useState } from 'react';

import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { api } from '../api.ts';

import { useWorkspacePanels } from './useWorkspacePanels.ts';
import { type Agent, type BotGroup, type Automation, type SessionRecord } from '../apiTypes.ts';

function useCatalog(revision: number) {
  const [agents, setAgents] = useState<Array<Agent>>([]);
  const [groups, setGroups] = useState<Array<BotGroup>>([]);
  const [automations, setAutomations] = useState<Array<Automation>>([]);
  const [error, setError] = useState('');
  const [initialLoading, setInitialLoading] = useState(true);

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
        })
        .finally(() => {
          if (!cancelled) setInitialLoading(false);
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

  return { agents, automations, groups, error, initialLoading };
}

/**
 * Coordinate route selection, polled catalogs, canonical conversations, and panels.
 * @returns Workspace records, loading feedback, refresh and metadata callbacks,
 * and responsive drawer and details controls.
 */
export function useWorkspace(pauseNavigation = false) {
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
  const { drawer, details, narrow, utility } = useWorkspacePanels(id);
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
    if (pauseNavigation || id || !selectedId) return;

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
  }, [id, selectedId, revision, navigate, pauseNavigation]);

  return {
    id,
    selectedId,
    selected,
    catalog,
    record,
    opening,
    error,
    drawer,
    details,
    narrow,
    utility,
    refresh,
    onMetadata,
  };
}

export type WorkspaceState = Omit<ReturnType<typeof useWorkspace>, 'utility'>;
