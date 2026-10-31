import { useEffect, useState } from 'react';

import { Archive, Plus } from 'lucide-react';

import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';

import { api, thinkingLevels, type Agent, type AgentInput, type ThinkingLevel } from '../api.js';

import {
  Feedback,
  Field,
  Loading,
  ModelOptions,
  Page,
  useAction,
  useResource,
} from '../components/common.js';

const loadAgents = () => api.agents(true);

const emptyAgent: AgentInput = {
  name: '',
  instructions: '',
  avatar_ref: null,
  model: null,
  thinking_level: null,
};

/**
 * Load agent profiles and show the route-selected profile editor.
 * @returns Agent settings navigation, loading feedback, and the create or edit form.
 */
export function AgentsScreen() {
  const { id } = useParams();
  const location = useLocation();
  const navigation = location.state as { error?: string } | null;
  const resource = useResource(loadAgents);
  const models = useResource(api.models);
  const profile = resource.value?.agents.find((agent) => String(agent.id) === id);

  return (
    <Page id="agent-settings" title="Agent settings">
      <div className="pageActions">
        <Link id="new-agent-link" className="button outline" to="/agents/new">
          <Plus size={16} /> New agent
        </Link>
      </div>
      <Feedback error={resource.error} />
      <Feedback error={navigation?.error} />
      {resource.error && (
        <button type="button" className="button outline" onClick={resource.reload}>
          Retry
        </button>
      )}
      {!resource.value ? (
        <>{!resource.error && <Loading label="Loading agents…" />}</>
      ) : (
        <div className="settingsGrid">
          <nav id="agent-settings-list" className="settingsNav" aria-label="Agent settings">
            {resource.value?.agents.map((agent) => (
              <Link
                id={`edit-agent-${agent.id}`}
                key={agent.id}
                to={`/agents/${agent.id}/edit`}
                aria-current={profile?.id === agent.id ? 'page' : undefined}
              >
                {agent.name}
                {agent.archived_at && <small>Archived</small>}
              </Link>
            ))}
          </nav>
          {id && !profile ? (
            <MissingAgent />
          ) : (
            <AgentForm
              key={id || 'new'}
              profile={profile}
              models={models.value?.models ?? []}
              modelsError={models.error}
              reload={resource.reload}
            />
          )}
        </div>
      )}
    </Page>
  );
}

function MissingAgent() {
  const navigate = useNavigate();

  useEffect(() => {
    navigate('/agents', { replace: true, state: { error: 'Agent not found' } });
  }, [navigate]);

  return <p role="status">Agent not found</p>;
}

function AgentOverrides({
  value,
  setValue,
  models,
  errors,
}: {
  value: AgentInput;
  setValue: (value: AgentInput) => void;
  models: Array<import('../api.js').Model>;
  errors: Record<string, Array<string>>;
}) {
  return (
    <section className="agentOverrides" aria-labelledby="agent-overrides-heading">
      <h3 id="agent-overrides-heading">Avatar and model overrides</h3>
      <div className="formStack">
        <Field
          label="Avatar initials"
          errors={errors.avatar_ref}
          hint="Up to three letters or numbers. Leave blank to use the agent’s name."
        >
          <input
            aria-invalid={!!errors.avatar_ref}
            id="agent-avatar"
            value={value.avatar_ref || ''}
            maxLength={3}
            pattern="[\p{L}\p{N}]+"
            onChange={(event) => setValue({ ...value, avatar_ref: event.target.value || null })}
          />
        </Field>
        <Field label="Model" errors={errors.model}>
          <select
            aria-invalid={!!errors.model}
            id="agent-model"
            value={value.model || ''}
            onChange={(event) => setValue({ ...value, model: event.target.value || null })}
          >
            <ModelOptions
              models={models}
              current={value.model || ''}
              defaultLabel="Project default"
            />
          </select>
        </Field>
        <Field label="Thinking level" errors={errors.thinking_level}>
          <select
            aria-invalid={!!errors.thinking_level}
            id="agent-thinking"
            value={value.thinking_level || ''}
            onChange={(event) =>
              setValue({
                ...value,
                thinking_level: (event.target.value || null) as ThinkingLevel | null,
              })
            }
          >
            <option value="">Project default</option>
            {thinkingLevels.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </section>
  );
}

function ArchiveAgent({ profile, reload }: { profile: Agent; reload: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const action = useAction();
  const navigate = useNavigate();

  if (profile.archived_at) return null;

  if (!confirm)
    return (
      <button
        id="archive-agent"
        className="button outline"
        type="button"
        onClick={() => setConfirm(true)}
      >
        <Archive size={16} /> Archive
      </button>
    );

  return (
    <div className="feedback warning">
      <p>Archive this agent? Conversations will be preserved.</p>
      <Feedback error={action.error} />
      <div className="actions">
        <button
          id="confirm-archive-agent"
          className="button outline small"
          type="button"
          disabled={action.pending}
          onClick={() =>
            void action.run(async () => {
              await api.archiveAgent(profile.id);
              reload();
              navigate('/agents');
            })
          }
        >
          Archive agent
        </button>
        <button className="button ghost small" type="button" onClick={() => setConfirm(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function AgentForm({
  profile,
  models,
  modelsError,
  reload,
}: {
  profile?: Agent;
  models: Array<import('../api.js').Model>;
  modelsError: string;
  reload: () => void;
}) {
  const [value, setValue] = useState<AgentInput>(
    profile
      ? {
          name: profile.name,
          instructions: profile.instructions,
          avatar_ref: profile.avatar_ref,
          model: profile.model,
          thinking_level: profile.thinking_level,
        }
      : emptyAgent,
  );
  const action = useAction();
  const navigate = useNavigate();

  return (
    <section aria-labelledby="agent-form-title">
      <h2 id="agent-form-title">{profile ? `Edit ${profile.name}` : 'Create an agent'}</h2>
      <form
        id="agent-form"
        className="formStack"
        onSubmit={(event) => {
          event.preventDefault();

          if (!value.name.trim()) {
            action.setError('Name cannot be blank.');

            return;
          }

          if (new TextEncoder().encode(value.instructions).length > 65536) {
            action.setError('Instructions must be at most 65,536 bytes.');

            return;
          }

          void action.run(async () => {
            const { agent } = await api.saveAgent(
              { ...value, name: value.name.trim() },
              profile?.id,
            );
            navigate(`/?agent=${agent.id}`);
          });
        }}
      >
        <Feedback error={action.error} />
        <Field label="Name" errors={action.fields.name}>
          <input
            aria-invalid={!!action.fields.name}
            id="agent-name"
            name="name"
            value={value.name}
            required
            maxLength={120}
            onChange={(event) => setValue({ ...value, name: event.target.value })}
          />
        </Field>
        <Field label="Instructions" errors={action.fields.instructions}>
          <textarea
            aria-invalid={!!action.fields.instructions}
            id="agent-instructions"
            name="instructions"
            rows={7}
            value={value.instructions}
            onChange={(event) => setValue({ ...value, instructions: event.target.value })}
          />
        </Field>
        <AgentOverrides value={value} setValue={setValue} models={models} errors={action.fields} />
        <Feedback error={modelsError} />
        {profile?.archived_at && (
          <p id="agent-archived-state" className="feedback warning">
            This agent is archived. Existing conversations are preserved.
          </p>
        )}
        <div className="formActions">
          <button id="save-agent" className="button primary" disabled={action.pending}>
            {action.pending ? 'Saving…' : 'Save agent'}
          </button>
          <Link className="button ghost" to={profile ? `/?agent=${profile.id}` : '/'}>
            Cancel
          </Link>
          {profile && <ArchiveAgent profile={profile} reload={reload} />}
        </div>
      </form>
    </section>
  );
}
