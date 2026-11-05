import { useState } from 'react';

import { Save, X } from 'lucide-react';

import { api, type Automation, type AutomationInput } from '../api.js';

import { Feedback, Field, useAction } from './common.js';

export function AutomationEditor({
  automation,
  onSaved,
  onCancel,
}: {
  automation: Automation;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState<AutomationInput>({
    job_name: automation.job_name,
    agent_id: automation.agent_id,
    schedule: automation.schedule,
    user_prompt: automation.user_prompt,
    enabled: automation.enabled,
    can_overlap: automation.can_overlap,
  });
  const action = useAction();
  const prefix = `automation-${automation.id}`;

  return (
    <form
      className="flex flex-col gap-4 px-2 py-4"
      aria-label={`Edit automation ${automation.job_name}`}
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => {
          await api.saveAutomation(value, automation.id);
          onSaved();
        });
      }}
    >
      <h3 className="text-sm font-semibold">Edit automation</h3>
      <Feedback error={action.error} />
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
      <Field
        label="Schedule"
        errors={action.fields.schedule}
        hint="Cron expression, for example 0 9 * * 1-5 for weekdays at 09:00. Uses the project timezone."
      >
        <input
          id={`${prefix}-schedule`}
          required
          value={value.schedule}
          aria-invalid={!!action.fields.schedule}
          onChange={(event) => setValue({ ...value, schedule: event.target.value })}
        />
      </Field>
      <Field label="Prompt" errors={action.fields.user_prompt}>
        <textarea
          id={`${prefix}-prompt`}
          rows={5}
          required
          value={value.user_prompt}
          aria-invalid={!!action.fields.user_prompt}
          onChange={(event) => setValue({ ...value, user_prompt: event.target.value })}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(event) => setValue({ ...value, enabled: event.target.checked })}
        />{' '}
        Enabled
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value.can_overlap}
          onChange={(event) => setValue({ ...value, can_overlap: event.target.checked })}
        />{' '}
        Allow overlapping runs
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          className="inline-flex size-8 items-center justify-center rounded-md bg-primary text-primary-content hover:bg-primary/90 pointer-coarse:size-11"
          aria-label="Save automation"
          title="Save automation"
          aria-busy={action.pending}
          disabled={action.pending}
        >
          <Save size={12} aria-hidden="true" />
        </button>
        <button
          className="inline-flex size-8 items-center justify-center rounded-md text-base-content hover:bg-base-content/10 pointer-coarse:size-11"
          aria-label="Cancel"
          title="Cancel"
          type="button"
          onClick={onCancel}
        >
          <X size={12} aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}
