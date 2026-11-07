import { Link } from 'react-router-dom';
import { RotateCw, Save, X } from 'lucide-react';

import { api } from '../api.ts';
import { type Automation, type AutomationInput } from '../apiTypes.ts';
import {
  draftFields,
  useFormDraft,
  useUnsavedFormWarning,
  type DraftValue,
} from '../hooks/useFormDraft.ts';

import { Feedback, Field, Loading, useAction, useResource } from './common.tsx';
import { AutomationSchedule, scheduleDescription } from './automationSchedule.tsx';
import { Action } from './actions.tsx';
import { useInvalidFocus } from '../hooks/useInvalidFocus.ts';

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
          <Action label="Retry timezone" icon={RotateCw} onClick={reload} />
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
          {value.enabled
            ? 'Scheduled runs will start at the next matching time.'
            : 'Paused. Enable scheduled runs when you are ready.'}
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
      <Action
        type="submit"
        label="Save automation"
        icon={Save}
        appearance="primary"
        aria-busy={pending}
        disabled={!ready}
      />
      <Action label="Cancel" icon={X} onClick={onCancel} disabled={pending} />
    </div>
  );
}

function AutomationPrompt({
  value,
  onChange,
  errors,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  errors?: Array<string>;
  id: string;
}) {
  return (
    <Field
      label="Prompt"
      errors={errors}
      hint="Tell this bot what to do on each run. Each automation has its own conversation."
    >
      <textarea
        id={id}
        rows={5}
        required
        value={value}
        aria-invalid={!!errors}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

function automationInput(agentId: number, automation?: Automation): AutomationInput {
  return {
    job_name: automation?.job_name ?? '',
    agent_id: agentId,
    schedule: automation?.schedule ?? '0 9 * * *',
    user_prompt: automation?.user_prompt ?? '',
    enabled: automation?.enabled ?? false,
    can_overlap: automation?.can_overlap ?? false,
  };
}

export function AutomationEditor({
  automation,
  agentId,
  onSaved,
  onCancel,
}: {
  automation?: Automation;
  agentId: number;
  onSaved: (notice: string) => void;
  onCancel: () => void;
}) {
  const initial = automationInput(agentId, automation);
  const draft = useFormDraft(`automation:${automation?.id ?? `new:${agentId}`}`, initial, (value) =>
    restoreAutomationDraft(value, agentId),
  );
  const { value, setValue } = draft;
  useUnsavedFormWarning(draft.dirty && !draft.available);
  const action = useAction();
  const settings = useResource(api.settings);
  const prefix = `automation-${automation?.id ?? 'new'}`;
  useInvalidFocus(action.fields, `${prefix}-form`);

  if (!draft.ready) return <Loading label="Loading automation draft…" />;

  return (
    <form
      id={`${prefix}-form`}
      className="flex flex-col gap-4 px-2 py-4"
      aria-label={automation ? `Edit automation ${automation.job_name}` : 'New automation'}
      onSubmit={(event) => {
        event.preventDefault();
        if (!settings.value) return;

        void action.run(async () => {
          await api.saveAutomation(value, automation?.id);
          draft.clear(value);
          onSaved(
            automation
              ? 'Automation changes saved.'
              : value.enabled
                ? 'Automation created. Scheduled runs enabled.'
                : 'Automation created. Paused.',
          );
        });
      }}
    >
      <h3 className="text-sm font-semibold">{automation ? 'Edit automation' : 'New automation'}</h3>
      <Feedback
        error={action.error}
        notice={draft.recovered ? 'Recovered your unsaved automation.' : undefined}
      />
      {action.pending && <p role="status">Saving automation…</p>}
      <fieldset disabled={action.pending} className="flex min-w-0 flex-col gap-4">
        <legend className="sr-only">Automation details</legend>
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
        <AutomationPrompt
          id={`${prefix}-prompt`}
          value={value.user_prompt}
          errors={action.fields.user_prompt}
          onChange={(user_prompt) => setValue({ ...value, user_prompt })}
        />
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
      </fieldset>
    </form>
  );
}
