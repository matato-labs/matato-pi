import { useState } from 'react';
import { ArrowRight, Pencil, Save, Trash2, X } from 'lucide-react';

import type { RemoteConnection, RemoteInput, SetupState } from '../../shared/desktop.ts';
import { Action } from '../../ui/components/actions.tsx';

export type Run = (message: string, operation: () => Promise<void>) => void;
type RemoteActions = {
  refresh: () => Promise<void>;
  connect: (id: string) => Promise<void>;
  run: Run;
};

function SavedServer({
  remote,
  edit,
  refresh,
  connect,
  run,
}: RemoteActions & { remote: RemoteConnection; edit: () => void }) {
  const [confirm, setConfirm] = useState(false);
  async function remove() {
    await window.matatoSetup!.remove(remote.id);
    await refresh();
  }
  return (
    <div className="row">
      <div>
        <strong>{remote.name}</strong>
        <code>{remote.origin}</code>
      </div>
      <div>
        {confirm ? (
          <>
            <Action
              icon={Trash2}
              label="Confirm removal"
              onClick={() => run('Removing connection…', remove)}
            />
            <Action icon={X} label="Cancel removal" onClick={() => setConfirm(false)} />
          </>
        ) : (
          <>
            <Action
              icon={ArrowRight}
              label="Connect"
              aria-label={`Connect to ${remote.name}`}
              onClick={() => run('Connecting…', () => connect(remote.id))}
            />
            <Action icon={Pencil} label="Edit" aria-label={`Edit ${remote.name}`} onClick={edit} />
            <Action
              icon={Trash2}
              label="Remove"
              aria-label={`Remove ${remote.name}`}
              onClick={() => setConfirm(true)}
            />
          </>
        )}
      </div>
    </div>
  );
}

const empty: RemoteInput = { name: '', origin: '' };

export function RemoteServers({
  state,
  refresh,
  connect,
  run,
}: RemoteActions & { state: SetupState }) {
  const [form, setForm] = useState<RemoteInput>(empty);
  async function save() {
    const saved = await window.matatoSetup!.save({
      ...form,
      name: form.name.trim(),
      origin: form.origin.trim(),
    });
    const target = saved.remotes.find((remote) => remote.name === form.name.trim());
    if (!target) throw new Error('Connection was not saved.');
    setForm(empty);
    await refresh();
    if (!form.id) await connect(target.id);
  }

  return (
    <>
      {!!state.remotes.length && (
        <section>
          <h2>Saved servers</h2>
          {state.remotes.map((remote) => (
            <SavedServer
              key={remote.id}
              remote={remote}
              edit={() => setForm(remote)}
              refresh={refresh}
              connect={connect}
              run={run}
            />
          ))}
        </section>
      )}
      <section>
        <h2>{form.id ? 'Edit saved server' : 'Connect to a private server'}</h2>
        <p>
          Use the HTTPS address of a running Matato Pi server. Remote connections do not need Docker
          on this computer.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            run(form.id ? 'Saving changes…' : 'Saving and connecting…', save);
          }}
        >
          <label className="field">
            Connection name
            <input
              required
              maxLength={100}
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              placeholder="Office"
            />
          </label>
          <label className="field">
            Server URL
            <input
              type="url"
              required
              maxLength={2048}
              value={form.origin}
              onChange={(event) => setForm({ ...form, origin: event.target.value })}
              placeholder="https://office.example.ts.net"
            />
          </label>
          <div className="actions">
            <Action
              className="primary"
              type="submit"
              icon={form.id ? Save : ArrowRight}
              label={form.id ? 'Save changes' : 'Save and connect'}
            />
            {form.id && <Action icon={X} label="Cancel edit" onClick={() => setForm(empty)} />}
          </div>
        </form>
      </section>
    </>
  );
}
