import { useEffect, useState } from 'react';

import { Archive, Plus, Save, X } from 'lucide-react';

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

import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../hooks/useFormDraft.js';

const loadAgents = () => api.agents(true);

function draftString(value: DraftValue, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength;
}

function nullableDraftString(value: DraftValue, maxLength: number): value is string | null {
  return value === null || draftString(value, maxLength);
}

function restoreAgent(value: DraftValue): AgentInput | null {
  if (
    !draftFields(value) ||
    !draftString(value.name, 120) ||
    !draftString(value.instructions, 131072) ||
    !nullableDraftString(value.avatar_ref, 3) ||
    !nullableDraftString(value.model, 512) ||
    !(
      value.thinking_level === null ||
      thinkingLevels.includes(value.thinking_level as ThinkingLevel)
    )
  )
    return null;
  return {
    name: value.name,
    instructions: value.instructions,
    avatar_ref: value.avatar_ref,
    model: value.model,
    thinking_level: value.thinking_level as ThinkingLevel | null,
  };
}

function agentValidationError(value: AgentInput): string {
  if (!value.name.trim()) return 'Name cannot be blank.';
  if (new TextEncoder().encode(value.instructions).length > 65536)
    return 'Instructions must be at most 65,536 bytes.';
  return '';
}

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
        <Field
          label="Thinking level"
          errors={errors.thinking_level}
          hint="Controls reasoning effort on supported models. Higher levels can take longer and use more tokens."
        >
          <select
            aria-invalid={!!errors.thinking_level}
            id="agent-thinking"
            aria-label="Thinking level"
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
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-error/10 px-4 py-2 text-sm font-semibold text-error hover:bg-error/20"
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
          <Archive size={16} aria-hidden="true" /> Archive bot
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
      <Field
        label="Name"
        errors={errors.name}
        hint="Choose a name that identifies this bot’s role, such as Travel planner."
      >
        <input
          aria-invalid={!!errors.name}
          id="agent-name"
          aria-label="Name"
          autoFocus={inline}
          name="name"
          value={value.name}
          required
          maxLength={120}
          onChange={(event) => setValue({ ...value, name: event.target.value })}
        />
      </Field>
      <Field
        label="Instructions"
        errors={errors.instructions}
        hint="Describe the bot’s role, tasks, and limits. Example: Help plan trips. Ask for dates and budget before suggesting an itinerary."
      >
        <textarea
          aria-invalid={!!errors.instructions}
          id="agent-instructions"
          aria-label="Instructions"
          name="instructions"
          rows={7}
          maxLength={131072}
          value={value.instructions}
          onChange={(event) => setValue({ ...value, instructions: event.target.value })}
        />
      </Field>
      <details
        open={
          Object.keys(errors).some((field) =>
            ['avatar_ref', 'model', 'thinking_level'].includes(field),
          ) || undefined
        }
      >
        <summary className="min-h-11 cursor-pointer rounded py-3 text-sm font-medium">
          Avatar and model overrides
        </summary>
        <AgentOverrides value={value} setValue={setValue} models={models} errors={errors} />
      </details>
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

interface AgentFormProps {
  profile?: Agent;
  models: Array<import('../api.js').Model>;
  modelsError: string;
  reload: () => void;
  onSaved?: () => void;
  onCancel?: () => void;
}

function agentInput(profile?: Agent): AgentInput {
  if (!profile) return emptyAgent;
  const { name, instructions, avatar_ref, model, thinking_level } = profile;
  return { name, instructions, avatar_ref, model, thinking_level };
}

export function AgentForm({
  profile,
  models,
  modelsError,
  reload,
  onSaved,
  onCancel,
}: AgentFormProps) {
  const draft = useFormDraft<AgentInput>(
    `bot:${profile?.id ?? 'new'}`,
    agentInput(profile),
    restoreAgent,
  );
  const { value, setValue } = draft;
  useUnsavedFormWarning(draft.dirty && !draft.available);
  const action = useAction();
  const navigate = useNavigate();

  if (!draft.ready) return <Loading label="Loading bot draft…" />;

  return (
    <section aria-labelledby="agent-form-title">
      <h2 id="agent-form-title" className="mb-6 text-xl font-semibold">
        {profile ? `Edit ${profile.name}` : 'Create a bot'}
      </h2>
      <form
        id="agent-form"
        className="flex flex-col gap-5"
        onInvalidCapture={(event) => {
          if (event.target instanceof HTMLElement)
            event.target.closest('details')?.setAttribute('open', '');
        }}
        onSubmit={(event) => {
          event.preventDefault();

          const error = agentValidationError(value);
          if (error) {
            action.setError(error);
            return;
          }

          void action.run(async () => {
            const { agent } = await api.saveAgent(
              { ...value, name: value.name.trim() },
              profile?.id,
            );
            draft.clear(value);
            if (onSaved) onSaved();
            else navigate(`/?agent=${agent.id}`);
          });
        }}
      >
        <Feedback error={action.error} />
        {draft.recovered && (
          <p role="status" className="text-sm text-muted">
            Recovered your unsaved bot draft.
          </p>
        )}
        {draft.dirty && !draft.available && (
          <p role="status" className="text-sm text-warning">
            Draft storage is unavailable. Keep this form open until you save.
          </p>
        )}
        <AgentFields
          value={value}
          setValue={setValue}
          models={models}
          errors={action.fields}
          inline={!!onCancel}
          archived={!!profile?.archived_at}
        />
        <Feedback error={modelsError} />
        <AgentFormActions
          profile={profile}
          action={action}
          reload={reload}
          onSaved={onSaved}
          onCancel={onCancel}
          cancelDraft={() => draft.clear(value)}
        />
      </form>
    </section>
  );
}

function AgentFormActions({
  profile,
  action,
  reload,
  onSaved,
  onCancel,
  cancelDraft,
}: {
  profile?: Agent;
  action: ReturnType<typeof useAction>;
  reload: () => void;
  onSaved?: () => void;
  onCancel?: () => void;
  cancelDraft: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 pt-5">
      <button
        id="save-agent"
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-content hover:bg-primary/90"
        aria-label="Save bot"
        title="Save bot"
        aria-busy={action.pending}
        disabled={action.pending}
      >
        <Save size={16} aria-hidden="true" /> Save bot
      </button>
      {onCancel ? (
        <button
          type="button"
          className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
          aria-label="Cancel"
          title="Cancel"
          disabled={action.pending}
          onClick={() => {
            cancelDraft();
            onCancel();
          }}
        >
          <X size={12} aria-hidden="true" />
        </button>
      ) : (
        <Link
          className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
          aria-label="Cancel"
          title="Cancel"
          onClick={cancelDraft}
          to={profile ? `/?agent=${profile.id}` : '/'}
        >
          <X size={12} aria-hidden="true" />
        </Link>
      )}
      {profile && <ArchiveAgent profile={profile} reload={reload} onArchived={onSaved} />}
    </div>
  );
}
