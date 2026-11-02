import { useCallback } from 'react';

import { Plus, Users } from 'lucide-react';

import { Link, useLocation } from 'react-router-dom';

import { groupsApi } from '../groupsApi.js';

import { useGroupPoll } from '../hooks/useGroupPoll.js';

/** Keep groups reachable even when the app has no selected direct conversation. */
export function GroupsNavigation() {
  const { pathname } = useLocation();
  const loader = useCallback((signal: AbortSignal) => groupsApi.list(signal), []);
  const groups = useGroupPoll(loader);

  return (
    <section className="groupsNavigation">
      <div className="sectionTitle">
        <h2>
          <Link to="/groups">Groups</Link>
        </h2>
        <Link className="iconButton" to="/groups/new" aria-label="Create group">
          <Plus size={18} aria-hidden="true" />
        </Link>
      </div>
      <nav aria-label="Groups">
        {groups.value?.groups.map((group) => {
          const to = `/groups/${encodeURIComponent(group.id)}`;

          return (
            <Link
              key={group.id}
              to={to}
              aria-label={`Open group ${group.name}`}
              aria-current={pathname === to ? 'page' : undefined}
              className={`botLink ${pathname === to ? 'selected' : ''}`}
            >
              <Users size={18} aria-hidden="true" />
              <span className="sessionSummary">
                <span className="sessionTitle">{group.name}</span>
                {group.archived_at && <span className="sessionSubtitle">Archived</span>}
              </span>
            </Link>
          );
        })}
        {groups.value?.groups.length === 0 && <p className="muted emptyList">No groups yet.</p>}
      </nav>
      {groups.error && (
        <p className="muted" role="status">
          Groups unavailable: {groups.error}
        </p>
      )}
      {groups.error && (
        <button type="button" className="textButton" onClick={groups.reload}>
          Retry groups
        </button>
      )}
    </section>
  );
}
