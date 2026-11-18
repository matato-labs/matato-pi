import { Check, Square, X } from 'lucide-react';
import { useRef, useState } from 'react';

import type { BrowserRuntimeScope } from '../../shared/browser.ts';
import { browserApi } from '../browserApi.ts';
import { Action } from './actions.tsx';
import { Feedback, useAction } from './common.tsx';

export function BrowserRecovery({
  sessionId,
  scope,
}: {
  sessionId: string;
  scope: BrowserRuntimeScope;
}) {
  const [confirmation, setConfirmation] = useState<BrowserRuntimeScope | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const action = useAction();

  return (
    <>
      {(confirmation || action.error) && (
        <div className="absolute inset-x-0 top-full z-20 border-b border-base-content/15 bg-base-100 p-3">
          <Feedback error={action.error} />
          {confirmation && (
            <>
              <p className="text-sm text-warning">
                End this runtime? This stops current bot work and closes its browser. Its temporary
                sign-in will be lost. This does not undo submitted actions.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Action
                  label="Confirm end runtime"
                  icon={Check}
                  appearance="danger"
                  aria-busy={action.pending}
                  onClick={() =>
                    void action.run(async () => {
                      await browserApi.end(sessionId, confirmation);
                      setConfirmation(null);
                    })
                  }
                />
                <Action
                  label="Cancel end runtime"
                  icon={X}
                  disabled={action.pending}
                  autoFocus
                  onClick={() => {
                    setConfirmation(null);
                    requestAnimationFrame(() => trigger.current?.focus());
                  }}
                />
              </div>
            </>
          )}
        </div>
      )}
      <Action
        ref={trigger}
        label="End runtime"
        icon={Square}
        iconOnly
        disabled={!!confirmation}
        aria-expanded={!!confirmation}
        onClick={() => setConfirmation({ ...scope })}
      />
    </>
  );
}
