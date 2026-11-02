import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { Link, useNavigate } from 'react-router-dom';

import type { Agent } from '../api.js';

import { groupsApi, type GroupJob, type GroupSnapshot } from '../groupsApi.js';

import { Feedback, Loading, useAction } from '../components/common.js';

import { GroupComposer } from '../components/groupComposer.js';

import { readableMentions } from '../components/groupMentions.js';

import { RichText } from '../components/transcript.js';

import { useGroupPoll } from '../hooks/useGroupPoll.js';

export function CreateGroup({ agents }: { agents: Array<Agent> }) {
  const [name, setName] = useState('');
  const [members, setMembers] = useState<Array<number>>([]);
  const action = useAction();
  const creating = useRef(false);
  const navigate = useNavigate();
  const active = agents.filter((agent) => !agent.archived_at);

  const create = () => {
    if (creating.current) return;

    const ids = members.filter((id) => active.some((agent) => agent.id === id));

    if (!name.trim() || ids.length < 2) {
      action.setError('Enter a group name and choose at least two active bots.');

      return;
    }

    creating.current = true;
    void action
      .run(async () => {
        const { group } = await groupsApi.create(name.trim(), ids);
        navigate(`/groups/${encodeURIComponent(group.id)}`);
      })
      .finally(() => {
        creating.current = false;
      });
  };

  return (
    <div className="groupStart">
      <h2>Create group</h2>
      <p className="muted">
        Groups reuse each bot’s existing conversation memory. Group messages are shared with the
        bots you mention.
      </p>
      <form
        aria-label="Create group"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <label htmlFor="group-name">Group name</label>
        <input
          id="group-name"
          value={name}
          maxLength={120}
          required
          disabled={action.pending}
          onChange={(event) => setName(event.target.value)}
        />
        <fieldset disabled={action.pending}>
          <legend>Members · choose at least two active bots</legend>
          {active.map((agent) => (
            <label key={agent.id} className="groupMemberChoice">
              <input
                type="checkbox"
                checked={members.includes(agent.id)}
                onChange={(event) =>
                  setMembers(
                    event.target.checked
                      ? [...members, agent.id]
                      : members.filter((id) => id !== agent.id),
                  )
                }
              />
              {agent.name}
            </label>
          ))}
          {active.length < 2 && (
            <p className="muted">Create at least two active bots before creating a group.</p>
          )}
        </fieldset>
        <button className="button primary" disabled={action.pending || active.length < 2}>
          Create group
        </button>
        <Feedback error={action.error} />
      </form>
    </div>
  );
}

function GroupReplyStatus({ jobs }: { jobs: Array<GroupJob> }) {
  return (
    <ul className="groupJobs" aria-label="Bot reply status">
      {jobs.map((job) => (
        <li key={job.id}>
          <span>
            {job.agent_name}: {job.status}
          </span>
          {job.error && <p className="feedback error">{job.error}</p>}
          {['waiting', 'uncertain'].includes(job.status) && (
            <Link to={`/?agent=${job.agent_id}`}>Open {job.agent_name} to resolve</Link>
          )}
        </li>
      ))}
    </ul>
  );
}

export function GroupHistory({ snapshot }: { snapshot: GroupSnapshot }) {
  const ref = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const jobsByMessage = new Map<string, Array<GroupJob>>();

  for (const job of snapshot.jobs) {
    const jobs = jobsByMessage.get(job.message_id) ?? [];

    jobs.push(job);
    jobsByMessage.set(job.message_id, jobs);
  }

  useLayoutEffect(() => {
    if (follow.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [snapshot]);

  return (
    <section
      ref={ref}
      className="transcript groupHistory"
      aria-label="Group message history"
      onScroll={() => {
        const node = ref.current;

        if (node) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 96;
      }}
    >
      {snapshot.messages.length === 0 && (
        <p className="muted">No messages yet. Mention a bot to start the conversation.</p>
      )}
      <div role="log" aria-label="Group messages" aria-live="polite" aria-relevant="additions text">
        {snapshot.messages.map((message) => (
          <article
            key={message.id}
            className={`groupMessage ${message.role}`}
            aria-label={`Message from ${message.author_name}`}
          >
            <header>
              <strong>{message.author_name}</strong>
              <time dateTime={message.inserted_at}>
                {new Date(message.inserted_at).toLocaleString()}
              </time>
            </header>
            <RichText text={readableMentions(message.text)} />
            {jobsByMessage.has(message.id) && (
              <GroupReplyStatus jobs={jobsByMessage.get(message.id)!} />
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

export function GroupConversation({ id }: { id: string }) {
  const loader = useCallback((signal: AbortSignal) => groupsApi.snapshot(id, signal), [id]);
  const resource = useGroupPoll(loader);
  const action = useAction();
  const snapshot = resource.value;

  if (!snapshot)
    return (
      <div className="groupStart">
        {resource.error ? (
          <>
            <Feedback error={resource.error} />
            <button className="button outline" type="button" onClick={resource.reload}>
              Retry group
            </button>
          </>
        ) : (
          <Loading label="Loading group…" />
        )}
      </div>
    );

  const archived = !!snapshot.group.archived_at;
  const archive = () =>
    void action.run(async () => {
      const { group } = await groupsApi.archive(id, !archived);
      resource.update((current) => (current ? { ...current, group } : current));
    });

  return (
    <>
      <div className="groupSummary">
        <div className="groupSummaryHeading">
          <h2>{snapshot.group.name}</h2>
          <button
            className="button outline"
            type="button"
            disabled={action.pending}
            onClick={archive}
          >
            {archived ? 'Restore group' : 'Archive group'}
          </button>
        </div>
        <p className="muted">
          Members:{' '}
          {snapshot.group.members
            .map((member) => `${member.name}${member.archived_at ? ' (archived)' : ''}`)
            .join(', ')}
        </p>
        <p className="muted">
          Groups reuse each bot’s existing conversation memory. Only your mentions start replies;
          bot replies never invoke other bots.
        </p>
        {archived && <p role="status">This group is archived. Restore it to send messages.</p>}
        <Feedback error={action.error || resource.error} />
        {resource.error && (
          <button className="textButton" type="button" onClick={resource.reload}>
            Retry group
          </button>
        )}
      </div>
      <GroupHistory snapshot={snapshot} />
      <GroupComposer
        group={snapshot.group}
        readOnly={archived || action.pending}
        sent={resource.reload}
      />
    </>
  );
}

export function GroupsHome() {
  return (
    <div className="groupStart">
      <h2>Shared conversations</h2>
      <p className="muted">
        Choose a group from the sidebar or create one with at least two active bots. Groups reuse
        each bot’s existing conversation memory.
      </p>
      <Link to="/groups/new" className="button primary">
        Create group
      </Link>
    </div>
  );
}
