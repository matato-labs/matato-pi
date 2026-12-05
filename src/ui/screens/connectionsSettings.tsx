import { Monitor } from 'lucide-react';

import { Action } from '../components/actions.tsx';
import { Feedback, useAction } from '../components/common.tsx';

export function ConnectionsSettings() {
  const action = useAction();
  const workspaces = window.desktop?.workspaces;
  return (
    <section id="settings-connections">
      <h2 className="mb-3 text-xl font-semibold">Desktop connections</h2>
      <p className="mb-4 text-sm text-muted">
        Manage saved servers and local Docker folders on this device. These settings are not shared
        with the server.
      </p>
      {workspaces?.openSetup ? (
        <Action
          icon={Monitor}
          label="Open connection setup"
          appearance="primary"
          aria-busy={action.pending}
          onClick={() => void action.run(() => workspaces.openSetup())}
        />
      ) : (
        <p>Open connection setup in Matato Pi Desktop.</p>
      )}
      <Feedback error={action.error} />
    </section>
  );
}
