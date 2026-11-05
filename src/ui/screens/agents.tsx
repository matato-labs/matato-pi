import { useEffect, useState } from 'react';

import { Archive, Check, Plus, Save, X } from 'lucide-react';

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
    <Page id="agent-settings" title="Bot settings">
      <div className="mb-6 flex justify-end">
        <Link
          id="new-agent-link"
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-semibold text-base-content hover:bg-base-content/10"
          to="/agents/new"
        >
          <Plus size={16} /> New bot
        </Link>
      </div>
      <Feedback error={resource.error} />
      <Feedback error={navigation?.error} />
      {resource.error && (
        <button
          type="button"
          className="inline-flex min-h-11 items-center justify-center rounded-md px-4 py-2 text-sm font-semibold text-base-content hover:bg-base-content/10"
          onClick={resource.reload}
        >
          Retry
        </button>
      )}
      {!resource.value ? (
        <>{!resource.error && <Loading label="Loading bots…" />}</>
      ) : (
        <div className="grid min-w-0 gap-6 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-10 [&>*]:min-w-0">
          <nav
            id="agent-settings-list"
            className="flex flex-wrap gap-1 sm:sticky sm:top-8 sm:flex-col sm:self-start"
            aria-label="Bot settings"
          >
            {resource.value?.agents.map((agent) => (
              <Link
                className="block min-h-11 rounded-md px-3 py-2.5 text-sm text-muted wrap-anywhere hover:text-base-content aria-[current=page]:bg-base-content/10 aria-[current=page]:font-semibold aria-[current=page]:text-base-content"
                id={`edit-agent-${agent.id}`}
                key={agent.id}
                to={`/agents/${agent.id}/edit`}
                aria-current={profile?.id === agent.id ? 'page' : undefined}
              >
                {agent.name}
                {agent.archived_at && <small className="block text-xs text-muted">Archived</small>}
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
    navigate('/agents', { replace: true, state: { error: 'Bot not found' } });
  }, [navigate]);

  return <p role="status">Bot not found</p>;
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
    <section className="py-4" aria-labelledby="agent-overrides-heading">
      <h3 id="agent-overrides-heading" className="mb-5 text-sm font-medium text-muted">
        Avatar and model overrides
      </h3>
      <div className="flex flex-col gap-5">
        <Field
          label="Avatar initials"
          errors={errors.avatar_ref}
          hint="Up to three letters or numbers. Leave blank to use the bot’s name."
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

function ArchiveAgent({
  profile,
  reload,
  onArchived,
}: {
  profile: Agent;
  reload: () => void;
  onArchived?: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const action = useAction();
  const navigate = useNavigate();

  if (profile.archived_at) return null;

  if (!confirm)
    return (
      <button
        id="archive-agent"
        className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
        aria-label="Archive"
        title="Archive bot"
        type="button"
        onClick={() => setConfirm(true)}
      >
        <Archive size={12} aria-hidden="true" />
      </button>
    );

  return (
    <div className="my-3 rounded-2xl bg-warning/10 px-4 py-3 text-warning wrap-anywhere">
      <p>Archive this bot? Conversations will be preserved.</p>
      <Feedback error={action.error} />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          id="confirm-archive-agent"
          className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
          aria-label="Archive bot"
          title="Confirm archive bot"
          type="button"
          disabled={action.pending}
          onClick={() =>
            void action.run(async () => {
              await api.archiveAgent(profile.id);
              reload();
              if (onArchived) onArchived();
              else navigate('/agents');
            })
          }
        >
          <Check size={12} aria-hidden="true" />
        </button>
        <button
          className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
          aria-label="Cancel"
          title="Cancel archive"
          type="button"
          onClick={() => setConfirm(false)}
        >
          <X size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function AgentFields({
  value,
  setValue,
  models,
  errors,
  inline,
  archived,
}: {
  value: AgentInput;
  setValue: (value: AgentInput) => void;
  models: Array<import('../api.js').Model>;
  errors: Record<string, Array<string>>;
  inline: boolean;
  archived: boolean;
}) {
  return (
    <>
      <Field label="Name" errors={errors.name}>
        <input
          aria-invalid={!!errors.name}
          id="agent-name"
          autoFocus={inline}
          name="name"
          value={value.name}
          required
          maxLength={120}
          onChange={(event) => setValue({ ...value, name: event.target.value })}
        />
      </Field>
      <Field label="Instructions" errors={errors.instructions}>
        <textarea
          aria-invalid={!!errors.instructions}
          id="agent-instructions"
          name="instructions"
          rows={7}
          value={value.instructions}
          onChange={(event) => setValue({ ...value, instructions: event.target.value })}
        />
      </Field>
      {inline ? (
        <details
          open={
            Object.keys(errors).some((field) =>
              ['avatar_ref', 'model', 'thinking_level'].includes(field),
            ) || undefined
          }
        >
          <summary className="cursor-pointer rounded text-sm font-medium">
            Avatar and model overrides
          </summary>
          <AgentOverrides value={value} setValue={setValue} models={models} errors={errors} />
        </details>
      ) : (
        <AgentOverrides value={value} setValue={setValue} models={models} errors={errors} />
      )}
      {archived && (
        <p
          id="agent-archived-state"
          className="my-3 rounded-2xl bg-warning/10 px-4 py-3 text-warning wrap-anywhere"
        >
          This bot is archived. Existing conversations are preserved.
        </p>
      )}
    </>
  );
}

export function AgentForm({
  profile,
  models,
  modelsError,
  reload,
  onSaved,
  onCancel,
}: {
  profile?: Agent;
  models: Array<import('../api.js').Model>;
  modelsError: string;
  reload: () => void;
  onSaved?: () => void;
  onCancel?: () => void;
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
      <h2 id="agent-form-title" className="mb-6 text-xl font-semibold">
        {profile ? `Edit ${profile.name}` : 'Create a bot'}
      </h2>
      <form
        id="agent-form"
        className="flex flex-col gap-5"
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
            if (onSaved) onSaved();
            else navigate(`/?agent=${agent.id}`);
          });
        }}
      >
        <Feedback error={action.error} />
        <AgentFields
          value={value}
          setValue={setValue}
          models={models}
          errors={action.fields}
          inline={!!onCancel}
          archived={!!profile?.archived_at}
        />
        <Feedback error={modelsError} />
        <div className="flex flex-wrap items-center gap-3 pt-5">
          <button
            id="save-agent"
            className="inline-flex size-8 items-center justify-center rounded-md bg-primary text-primary-content hover:bg-primary/90 pointer-coarse:size-11"
            aria-label="Save bot"
            title="Save bot"
            aria-busy={action.pending}
            disabled={action.pending}
          >
            <Save size={12} aria-hidden="true" />
          </button>
          {onCancel ? (
            <button
              type="button"
              className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
              aria-label="Cancel"
              title="Cancel"
              onClick={onCancel}
            >
              <X size={12} aria-hidden="true" />
            </button>
          ) : (
            <Link
              className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
              aria-label="Cancel"
              title="Cancel"
              to={profile ? `/?agent=${profile.id}` : '/'}
            >
              <X size={12} aria-hidden="true" />
            </Link>
          )}
          {profile && <ArchiveAgent profile={profile} reload={reload} onArchived={onSaved} />}
        </div>
      </form>
    </section>
  );
}
