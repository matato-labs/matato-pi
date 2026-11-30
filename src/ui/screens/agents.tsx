import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Plus, RotateCw, Save, Trash2, X } from 'lucide-react';

import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';

import { api } from '../api.ts';
import { thinkingLevels, type Agent, type AgentInput, type ThinkingLevel } from '../apiTypes.ts';

import {
  Feedback,
  Field,
  Loading,
  ModelOptions,
  Page,
  useAction,
  useResource,
} from '../components/common.tsx';

import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../hooks/useFormDraft.ts';

import { Action, ActionLink } from '../components/actions.tsx';
import { BotRole } from '../components/botRole.tsx';
import { AvatarPicker } from '../components/avatarPicker.tsx';
import { useInvalidFocus } from '../hooks/useInvalidFocus.ts';

const loadAgents = () => api.agents(true);

function draftString(value: DraftValue, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength;
}

function nullableDraftString(value: DraftValue, maxLength: number): value is string | null {
  return value === null || draftString(value, maxLength);
}

function validDraftThinking(value: DraftValue): value is ThinkingLevel | null {
  return value === null || thinkingLevels.includes(value as ThinkingLevel);
}

function restoreAgent(value: DraftValue, savedRole: string | null): AgentInput | null {
  if (!draftFields(value)) return null;
  const { role = savedRole } = value;

  if (
    !draftString(value.name, 120) ||
    !nullableDraftString(role, 80) ||
    !draftString(value.instructions, 131072) ||
    !nullableDraftString(value.avatar_ref, 64) ||
    !nullableDraftString(value.model, 512) ||
    !validDraftThinking(value.thinking_level)
  )
    return null;
  return {
    name: value.name,
    role,
    instructions: value.instructions,
    avatar_ref: value.avatar_ref,
    model: value.model,
    thinking_level: value.thinking_level,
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
  role: null,
  instructions: '',
  avatar_ref: 'image:1',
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
        <ActionLink
          id="new-agent-link"
          to="/agents/new"
          state={{ backgroundLocation: location }}
          label="New bot"
          icon={Plus}
        />
      </div>
      <Feedback error={resource.error} />
      <Feedback error={navigation?.error} />
      {resource.error && <Action label="Retry" icon={RotateCw} onClick={resource.reload} />}
      {!resource.value ? (
        <>{!resource.error && <Loading label="Loading bots…" />}</>
      ) : (
        <div className="grid min-w-0 gap-6 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-10 [&>*]:min-w-0">
          <AgentNavigation agents={resource.value.agents} selectedId={profile?.id} />
          <SelectedAgent
            id={id}
            profile={profile}
            models={models.value?.models ?? []}
            modelsError={models.error}
            reload={resource.reload}
          />
        </div>
      )}
    </Page>
  );
}

function SelectedAgent({ id, ...props }: AgentFormProps & { id?: string }) {
  if (!id) return <p className="text-sm text-muted">Select a bot to edit, or create a new bot.</p>;
  if (!props.profile) return <MissingAgent />;

  return <AgentForm key={id || 'new'} {...props} />;
}

function AgentNavigation({ agents, selectedId }: { agents: Array<Agent>; selectedId?: number }) {
  return (
    <nav
      id="agent-settings-list"
      className="flex flex-wrap gap-1 sm:sticky sm:top-8 sm:flex-col sm:self-start"
      aria-label="Bot settings"
    >
      {agents.map((agent) => (
        <Link
          className="block min-h-11 rounded-md px-3 py-2.5 text-sm text-muted wrap-anywhere hover:text-base-content aria-[current=page]:bg-base-content/10 aria-[current=page]:font-semibold aria-[current=page]:text-base-content"
          id={`edit-agent-${agent.id}`}
          key={agent.id}
          to={`/agents/${agent.id}/edit`}
          aria-current={selectedId === agent.id ? 'page' : undefined}
        >
          {agent.name}
          <BotRole role={agent.role} />
          {agent.archived_at && <small className="block text-xs text-muted">Archived</small>}
        </Link>
      ))}
    </nav>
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
  prefix,
  value,
  setValue,
  models,
  errors,
}: {
  prefix: string;
  value: AgentInput;
  setValue: (value: AgentInput) => void;
  models: Array<import('../apiTypes.ts').Model>;
  errors: Record<string, Array<string>>;
}) {
  return (
    <section className="py-4" aria-labelledby={`${prefix}-overrides-heading`}>
      <h3 id={`${prefix}-overrides-heading`} className="mb-5 text-sm font-medium text-muted">
        Model overrides
      </h3>
      <div className="flex flex-col gap-5">
        <Field label="Model" errors={errors.model}>
          <select
            aria-invalid={!!errors.model}
            id={`${prefix}-model`}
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
            id={`${prefix}-thinking`}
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

function DeleteAgent({
  profile,
  action,
  reload,
  onDeleted,
}: {
  profile: Agent;
  action: ReturnType<typeof useAction>;
  reload: () => void;
  onDeleted: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const navigate = useNavigate();
  const restoreFocus = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirm && restoreFocus.current) {
      trigger.current?.focus();
      restoreFocus.current = false;
    }
  }, [confirm]);

  if (!confirm)
    return (
      <Action
        ref={trigger}
        id="delete-agent"
        label="Delete"
        icon={Trash2}
        iconOnly={false}
        appearance="danger"
        disabled={action.pending}
        onClick={() => setConfirm(true)}
      />
    );

  return (
    <div className="my-3 rounded-2xl bg-warning/10 px-4 py-3 text-warning wrap-anywhere">
      <p id="delete-agent-warning">
        Delete this bot? This stops its work and hides the bot, its conversations, and its
        automations. All records and files are retained.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Action
          id="confirm-delete-agent"
          label="Delete bot"
          icon={Trash2}
          iconOnly={false}
          aria-describedby="delete-agent-warning"
          appearance="danger"
          aria-busy={action.pending}
          disabled={action.pending}
          onClick={() =>
            void action.run(async () => {
              await api.deleteAgent(profile.id);
              onDeleted();
              reload();
              navigate('/', { replace: true, state: { resetWorkspace: true } });
            })
          }
        />
        <Action
          label="Cancel"
          icon={X}
          iconOnly={false}
          autoFocus
          disabled={action.pending}
          onClick={() => {
            restoreFocus.current = true;
            setConfirm(false);
          }}
        />
      </div>
    </div>
  );
}

function AgentFields({
  prefix,
  value,
  setValue,
  models,
  errors,
  inline,
  archived,
  children,
}: {
  value: AgentInput;
  setValue: (value: AgentInput) => void;
  models: Array<import('../apiTypes.ts').Model>;
  errors: Record<string, Array<string>>;
  prefix: string;
  inline: boolean;
  archived: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      <AvatarPicker
        name={value.name}
        value={value.avatar_ref}
        onChange={(avatar_ref) => setValue({ ...value, avatar_ref })}
        errors={errors.avatar_ref}
      />
      <Field label="Name" errors={errors.name}>
        <input
          aria-invalid={!!errors.name}
          id={`${prefix}-name`}
          aria-label="Name"
          autoFocus={inline}
          name="name"
          value={value.name}
          required
          maxLength={120}
          onChange={(event) => setValue({ ...value, name: event.target.value })}
        />
      </Field>
      <Field label="Role" errors={errors.role}>
        <input
          aria-invalid={!!errors.role}
          id={`${prefix}-role`}
          name="role"
          placeholder="e.g. Software Engineer"
          maxLength={80}
          value={value.role ?? ''}
          onChange={(event) => setValue({ ...value, role: event.target.value || null })}
        />
      </Field>
      <Field label="Instructions" errors={errors.instructions}>
        <textarea
          aria-invalid={!!errors.instructions}
          id={`${prefix}-instructions`}
          aria-label="Instructions"
          name="instructions"
          rows={inline ? 4 : 7}
          maxLength={131072}
          value={value.instructions}
          onChange={(event) => setValue({ ...value, instructions: event.target.value })}
        />
      </Field>
      {children}
      <details
        open={
          Object.keys(errors).some((field) => ['model', 'thinking_level'].includes(field)) ||
          undefined
        }
      >
        <summary className="min-h-11 cursor-pointer rounded py-3 text-sm font-medium">
          Model overrides
        </summary>
        <AgentOverrides
          prefix={prefix}
          value={value}
          setValue={setValue}
          models={models}
          errors={errors}
        />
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
  models: Array<import('../apiTypes.ts').Model>;
  modelsError: string;
  reload: () => void;
  onSaved?: () => void;
  onDeleted?: () => void;
  inline?: boolean;
  onCancel?: () => void;
}

function agentInput(profile?: Agent): AgentInput {
  if (!profile) return emptyAgent;
  const { name, role, instructions, avatar_ref, model, thinking_level } = profile;
  return { name, role, instructions, avatar_ref, model, thinking_level };
}

function AgentCategory({
  profile,
  action,
  reload,
}: {
  profile: Agent;
  action: ReturnType<typeof useAction>;
  reload: () => void;
}) {
  const groups = useResource(api.botGroups);
  const current = profile.is_main ? 'main' : String(profile.bot_group_id ?? 'ungrouped');
  const [category, setCategory] = useState(current);

  useEffect(() => setCategory(current), [current, profile.id]);

  return (
    <div className="relative">
      <span className="absolute top-0 right-0 text-xs text-muted">Auto-save</span>
      <Field label="Category">
        <select
          id="agent-category"
          value={category}
          disabled={action.pending || groups.loading || !!groups.error}
          onChange={(event) => {
            if (action.pending || groups.loading || groups.error) return;
            const destination = event.target.value;
            void action.run(async () => {
              const { agent } = await api.moveBot(
                profile.id,
                /^\d+$/.test(destination) ? Number(destination) : null,
                destination === 'main',
              );
              setCategory(agent.is_main ? 'main' : String(agent.bot_group_id ?? 'ungrouped'));
              reload();
            }, 'Category saved.');
          }}
        >
          <option value="main">Main Bots</option>
          <option value="ungrouped">Ungrouped</option>
          {!groups.value?.groups.some((group) => String(group.id) === category) &&
            /^\d+$/.test(category) && <option value={category}>Current category</option>}
          {groups.value?.groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>
      </Field>
      {groups.loading && <p role="status">Loading categories…</p>}
      <Feedback error={groups.error} />
      {groups.error && <Action label="Retry categories" icon={RotateCw} onClick={groups.reload} />}
    </div>
  );
}

export function AgentForm({
  profile,
  models,
  modelsError,
  reload,
  onSaved,
  onDeleted,
  inline = false,
  onCancel,
}: AgentFormProps) {
  const draft = useFormDraft<AgentInput>(
    `bot:${profile?.id ?? 'new'}`,
    agentInput(profile),
    (value) => restoreAgent(value, profile?.role ?? null),
  );
  const { value, setValue } = draft;
  const unsavedWithoutStorage = draft.dirty && !draft.available;
  useUnsavedFormWarning(unsavedWithoutStorage);
  const action = useAction();
  const prefix = profile ? 'agent' : 'new-agent';
  useInvalidFocus(action.fields, `${prefix}-form`);
  const navigate = useNavigate();
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (!draft.ready) return <Loading label="Loading bot draft…" />;

  return (
    <section aria-labelledby={`${prefix}-form-title`}>
      <h2 id={`${prefix}-form-title`} className="mb-6 text-xl font-semibold">
        {profile ? `Edit ${profile.name}` : 'Create a bot'}
      </h2>
      <form
        id={`${prefix}-form`}
        className="flex flex-col gap-5"
        onInvalidCapture={(event) => {
          if (event.target instanceof HTMLElement)
            event.target.closest('details')?.setAttribute('open', '');
        }}
        onSubmit={(event) => {
          event.preventDefault();

          if (action.pending) return;

          const error = agentValidationError(value);
          if (error) {
            action.setError(error);
            document
              .getElementById(`${prefix}-${value.name.trim() ? 'instructions' : 'name'}`)
              ?.focus();
            return;
          }

          void action.run(async () => {
            const { agent } = await api.saveAgent(
              { ...value, name: value.name.trim() },
              profile?.id,
            );
            draft.clear(value);
            if (!mounted.current) return;
            if (onSaved) onSaved();
            else navigate(`/?agent=${agent.id}`);
          });
        }}
      >
        <Feedback error={action.error} notice={action.notice} />
        <AgentDraftFeedback recovered={draft.recovered} unavailable={unsavedWithoutStorage} />
        <Feedback error={modelsError} />
        {action.pending && <p role="status">Saving changes…</p>}
        <fieldset disabled={action.pending} className="flex min-w-0 flex-col gap-5">
          <legend className="sr-only">Bot details</legend>
          <AgentFields
            prefix={prefix}
            value={value}
            setValue={setValue}
            models={models}
            errors={action.fields}
            inline={inline}
            archived={!!profile?.archived_at}
          >
            {profile && <AgentCategory profile={profile} action={action} reload={reload} />}
          </AgentFields>
          <AgentFormActions
            profile={profile}
            action={action}
            reload={reload}
            onCancel={onCancel}
            onDeleted={() => {
              draft.clear(value);
              onDeleted?.();
            }}
          />
        </fieldset>
      </form>
    </section>
  );
}

function AgentDraftFeedback({
  recovered,
  unavailable,
}: {
  recovered: boolean;
  unavailable: boolean;
}) {
  return (
    <>
      {recovered && (
        <p role="status" className="text-sm text-muted">
          Recovered your unsaved bot draft.
        </p>
      )}
      {unavailable && (
        <p role="status" className="text-sm text-warning">
          Draft storage is unavailable. Keep this form open until you save.
        </p>
      )}
    </>
  );
}

function AgentFormActions({
  profile,
  action,
  reload,
  onDeleted,
  onCancel,
}: {
  profile?: Agent;
  action: ReturnType<typeof useAction>;
  reload: () => void;
  onDeleted: () => void;
  onCancel?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 pt-5">
      <Action
        id={profile ? 'save-agent' : 'save-new-agent'}
        type="submit"
        label="Save bot"
        icon={Save}
        iconOnly={false}
        appearance="primary"
        aria-busy={action.pending}
        disabled={action.pending}
      />
      {onCancel && <Action label="Cancel" icon={X} onClick={onCancel} disabled={action.pending} />}
      {profile && (
        <DeleteAgent profile={profile} action={action} reload={reload} onDeleted={onDeleted} />
      )}
    </div>
  );
}
