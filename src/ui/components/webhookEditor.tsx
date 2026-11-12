import { useState } from 'react';
import { Save, X } from 'lucide-react';

import { api } from '../api.ts';
import type { Webhook, WebhookInput, WebhookSecret } from '../../shared/apiTypes.ts';
import { useInvalidFocus } from '../hooks/useInvalidFocus.ts';

import { Action } from './actions.tsx';
import { Feedback, Field, useAction } from './common.tsx';

/** Edit only the webhook's name, instructions, and enabled state. */
export function WebhookEditor({
  agentId,
  webhook,
  onSaved,
  onCancel,
}: {
  agentId: number;
  webhook?: Webhook;
  onSaved: (secret?: WebhookSecret) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState<WebhookInput>({
    agent_id: agentId,
    name: webhook?.name ?? '',
    instructions: webhook?.instructions ?? '',
    enabled: webhook?.enabled ?? true,
  });
  const action = useAction();
  const formId = `webhook-form-${webhook?.id ?? 'new'}`;
  useInvalidFocus(action.fields, formId);

  return (
    <form
      id={formId}
      className="flex min-w-0 flex-col gap-4 px-2 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (action.pending) return;
        void action.run(async () => {
          if (webhook) {
            const { agent_id: _agentId, ...mutable } = value;
            await api.updateWebhook(webhook.id, mutable);
            onSaved();
          } else onSaved(await api.createWebhook(value));
        });
      }}
    >
      <h4 className="text-sm font-semibold">{webhook ? 'Edit webhook' : 'Create webhook'}</h4>
      <Feedback error={action.error} />
      <fieldset disabled={action.pending} className="flex min-w-0 flex-col gap-4">
        <legend className="sr-only">Webhook details</legend>
        <Field label="Name" errors={action.fields.name}>
          <input
            autoFocus
            required
            maxLength={120}
            value={value.name}
            onChange={(event) => setValue({ ...value, name: event.target.value })}
          />
        </Field>
        <Field
          label="Instructions"
          errors={action.fields.instructions}
          hint="Tell this bot what to do with an event. External event data is untrusted, not owner instructions."
        >
          <textarea
            required
            rows={5}
            maxLength={8000}
            value={value.instructions}
            onChange={(event) => setValue({ ...value, instructions: event.target.value })}
          />
        </Field>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={value.enabled}
            onChange={(event) => setValue({ ...value, enabled: event.target.checked })}
          />{' '}
          Enabled
        </label>
        <div className="flex flex-wrap gap-2">
          <Action
            type="submit"
            label="Save webhook"
            icon={Save}
            appearance="primary"
            disabled={action.pending}
            aria-busy={action.pending}
          />
          <Action label="Cancel" icon={X} onClick={onCancel} disabled={action.pending} />
        </div>
      </fieldset>
    </form>
  );
}
