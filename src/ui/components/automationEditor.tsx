import { Link } from 'react-router-dom';

import { api, type Automation, type AutomationInput } from '../api.js';
import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../hooks/useFormDraft.js';

import { Feedback, Field, Loading, useAction, useResource } from './common.js';
import { AutomationSchedule, scheduleDescription } from './automationSchedule.js';

function ScheduleTimezone({
  schedule,
  timezone,
  error,
  reload,
}: {
  schedule: string;
  timezone?: string;
  error: string;
  reload: () => void;
}) {
  return (
    <div className="text-xs leading-relaxed text-muted" role="status">
      {timezone ? (
        <p>
          {scheduleDescription(schedule)} · {timezone}.{' '}
          <Link className="underline underline-offset-4" to="/settings">
            Change timezone
          </Link>
        </p>
      ) : error ? (
        <>
          <Feedback error={`Could not load the schedule timezone. ${error}`} />
          <button type="button" className="min-h-11 underline underline-offset-4" onClick={reload}>
            Retry timezone
          </button>
        </>
      ) : (
        <Loading label="Loading schedule timezone…" />
      )}
    </div>
  );
}

function RunOptions({
  value,
  setValue,
  creating,
}: {
  value: AutomationInput;
  setValue: (value: AutomationInput) => void;
  creating: boolean;
}) {
  return (
    <>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(event) => setValue({ ...value, enabled: event.target.checked })}
        />{' '}
        Enabled
      </label>
      {creating && (
        <p className="text-xs leading-relaxed text-muted">
          Starts paused. Enable it when you are ready for scheduled runs.
        </p>
      )}
      <details>
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">
          Advanced run options
        </summary>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={value.can_overlap}
            onChange={(event) => setValue({ ...value, can_overlap: event.target.checked })}
          />{' '}
          Allow overlapping runs
        </label>
        <p className="text-xs leading-relaxed text-muted">
          Allow another run to start before the previous one finishes.
        </p>
      </details>
    </>
  );
}

function restoreAutomationDraft(value: DraftValue, agentId: number): AutomationInput | null {
  if (
    !draftFields(value) ||
    value.agent_id !== agentId ||
    typeof value.job_name !== 'string' ||
    typeof value.schedule !== 'string' ||
    typeof value.user_prompt !== 'string' ||
    typeof value.enabled !== 'boolean' ||
    typeof value.can_overlap !== 'boolean'
  )
    return null;

  return {
    agent_id: agentId,
    job_name: value.job_name,
    schedule: value.schedule,
    user_prompt: value.user_prompt,
    enabled: value.enabled,
    can_overlap: value.can_overlap,
  };
}

function AutomationActions({
  pending,
  ready,
  onCancel,
}: {
  pending: boolean;
  ready: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <button
        className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-content hover:bg-primary/90"
        aria-label="Save automation"
        title="Save automation"
        aria-busy={pending}
        disabled={pending || !ready}
      >
        Save automation
      </button>
      <button
        className="inline-flex min-h-11 items-center justify-center rounded-md px-4 py-2 text-sm font-semibold text-base-content hover:bg-base-content/10"
        type="button"
        title="Cancel"
        onClick={onCancel}
        disabled={pending}
      >
        Cancel
      </button>
    </div>
  );
}

export function AutomationEditor({
  automation,
  agentId,
  onSaved,
  onCancel,
}: {
  automation?: Automation;
  agentId: number;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const initial: AutomationInput = {
    job_name: automation?.job_name ?? '',
    agent_id: agentId,
    schedule: automation?.schedule ?? '0 9 * * *',
    user_prompt: automation?.user_prompt ?? '',
    enabled: automation?.enabled ?? false,
    can_overlap: automation?.can_overlap ?? false,
  };
  const draft = useFormDraft(`automation:${automation?.id ?? `new:${agentId}`}`, initial, (value) =>
    restoreAutomationDraft(value, agentId),
  );
  const { value, setValue } = draft;
  useUnsavedFormWarning(draft.dirty && !draft.available);
  const action = useAction();
  const settings = useResource(api.settings);
  const prefix = `automation-${automation?.id ?? 'new'}`;

  if (!draft.ready) return <Loading label="Loading automation draft…" />;

  return (
    <form
      className="flex flex-col gap-4 px-2 py-4"
      aria-label={automation ? `Edit automation ${automation.job_name}` : 'New automation'}
      onSubmit={(event) => {
        event.preventDefault();
        if (!settings.value) return;

        void action.run(async () => {
          await api.saveAutomation(value, automation?.id);
          draft.clear(value);
          onSaved();
        });
      }}
    >
      <h3 className="text-sm font-semibold">{automation ? 'Edit automation' : 'New automation'}</h3>
      <Feedback
        error={action.error}
        notice={draft.recovered ? 'Recovered your unsaved automation.' : undefined}
      />
      <Field label="Automation name" errors={action.fields.job_name}>
        <input
          autoFocus
          id={`${prefix}-name`}
          required
          value={value.job_name}
          aria-invalid={!!action.fields.job_name}
          onChange={(event) => setValue({ ...value, job_name: event.target.value })}
        />
      </Field>
      <AutomationSchedule
        schedule={value.schedule}
        onChange={(schedule) => setValue({ ...value, schedule })}
        errors={action.fields.schedule}
      />
      <ScheduleTimezone
        schedule={value.schedule}
        timezone={settings.value?.configuration.timezone}
        error={settings.error}
        reload={settings.reload}
      />
      <Field
        label="Prompt"
        errors={action.fields.user_prompt}
        hint="Tell this bot what to do on each run. Each automation has its own conversation."
      >
        <textarea
          id={`${prefix}-prompt`}
          rows={5}
          required
          value={value.user_prompt}
          aria-invalid={!!action.fields.user_prompt}
          onChange={(event) => setValue({ ...value, user_prompt: event.target.value })}
        />
      </Field>
      <RunOptions value={value} setValue={setValue} creating={!automation} />
      <AutomationActions
        pending={action.pending}
        ready={!!settings.value && draft.ready}
        onCancel={() => {
          draft.setValue(initial);
          draft.clear(initial);
          onCancel();
        }}
      />
    </form>
  );
}
