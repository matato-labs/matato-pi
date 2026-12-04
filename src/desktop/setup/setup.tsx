import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Bot, Download, FolderOpen, Globe2, Monitor, Play, RotateCw } from 'lucide-react';

import type { SetupState } from '../../shared/desktop.ts';
import { Action } from '../../ui/components/actions.tsx';
import { RemoteServers, type Run } from './remoteServers.tsx';

function DirectoryChoices({
  state,
  refresh,
  run,
}: {
  state: SetupState;
  refresh: (s: SetupState) => void;
  run: Run;
}) {
  const folders = state.folders;
  if (!folders)
    return (
      <p role="alert">
        Could not read the desktop folder choices. Restore or rename mountFolders.json in your
        Desktop profile and restart Desktop. Remote connections still work.
      </p>
    );
  return (
    <section>
      <h2>Start a local server</h2>
      <p>
        Docker runs the server on this computer, even after you close Desktop. These folders stay on
        your disk when the container is replaced.
      </p>
      <div className="rows">
        {(['data', 'pi'] as const).map((field) => {
          const label = field === 'data' ? 'Matato data folder' : 'Pi profile folder';
          return (
            <div key={field} className="row">
              <div>
                <strong>{label}</strong>
                <code>{folders[field]}</code>
              </div>
              <Action
                label="Choose folder"
                aria-label={`Choose ${label}`}
                icon={FolderOpen}
                onClick={() =>
                  run('Choosing folder…', async () =>
                    refresh(await window.matatoSetup!.choose(field)),
                  )
                }
              />
            </div>
          );
        })}
      </div>
      <p className="note">
        Using existing data? Stop the previous server and back up both folders first. Select the
        whole Pi profile (the folder containing <code>agent</code>). Docker can read and write its
        credentials, extensions, and sessions.
      </p>
      <div className="actions">
        <Action
          className="primary"
          icon={Play}
          label="Start with Docker"
          onClick={() =>
            run('Starting Docker. The first image download can take several minutes…', () =>
              window.matatoSetup!.start(),
            )
          }
        />
        {state.canImport && (
          <Action
            icon={Download}
            label="Import saved connections"
            onClick={() =>
              run('Importing connections…', async () =>
                refresh(await window.matatoSetup!.importLegacy()),
              )
            }
          />
        )}
      </div>
    </section>
  );
}

function useSetup() {
  const [remote, setRemote] = useState(false);
  const [state, setState] = useState<SetupState | null>(null);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const running = useRef(false);

  const refresh = async () => setState(await window.matatoSetup!.state());
  useEffect(() => {
    if (!window.matatoSetup) {
      setError('Open connection setup in Matato Pi Desktop.');
      return;
    }
    void window.matatoSetup
      .state()
      .then((initial) => {
        setRemote(initial.remote);
        if (initial.remote && initial.error) setError(initial.error);
        setState(initial);
      })
      .catch(() => setError('Desktop setup is unavailable. Restart Matato Pi to retry.'));
  }, []);

  const run: Run = (message, operation) => {
    if (running.current) return;
    running.current = true;
    setError('');
    setPending(message);
    void operation()
      .catch((cause) =>
        setError(
          cause instanceof Error
            ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
            : 'The operation failed. Retry.',
        ),
      )
      .finally(() => {
        running.current = false;
        setPending('');
      });
  };
  const connect = async (id: string) => {
    const result = await window.desktop!.workspaces.connect(id);
    if (!result.loadedId) throw new Error(result.error ?? 'Connection failed. Retry.');
  };

  return { state, setState, remote, setRemote, pending, error, setError, refresh, connect, run };
}

function ServerLocation({
  remote,
  select,
}: {
  remote: boolean;
  select: (remote: boolean) => void;
}) {
  return (
    <div className="switch" role="radiogroup" aria-label="Server location">
      {([false, true] as const).map((value) => (
        <label key={String(value)}>
          {value ? <Globe2 size={18} /> : <Monitor size={18} />}
          <input
            type="radio"
            name="location"
            checked={remote === value}
            onChange={() => select(value)}
          />
          {value ? 'Remote server' : 'This computer'}
        </label>
      ))}
    </div>
  );
}

function LocalServer({
  state,
  refresh,
  run,
  connect,
}: {
  state: SetupState;
  refresh: (s: SetupState) => void;
  run: Run;
  connect: (id: string) => Promise<void>;
}) {
  return (
    <>
      <div className="endpoint">
        <div>
          <strong>Local connection</strong>
          <code>{state.localOrigin}</code>
        </div>
        <Action
          icon={RotateCw}
          label="Retry connection"
          onClick={() => run('Checking the local server…', () => connect('local'))}
        />
      </div>
      {state.error && <p role="status">{state.error}</p>}
      {window.desktop?.platform === 'linux' && (
        <DirectoryChoices state={state} refresh={refresh} run={run} />
      )}
    </>
  );
}

function Setup() {
  const { state, setState, remote, setRemote, pending, error, setError, refresh, connect, run } =
    useSetup();
  return (
    <main>
      <header>
        <Bot aria-hidden="true" /> Matato Pi
      </header>
      <h1>Connect to a workspace</h1>
      <p>Choose the computer that runs your bots and stores your conversations.</p>
      <fieldset disabled={!!pending} aria-label="Connection setup">
        <ServerLocation
          remote={remote}
          select={(value) => {
            setRemote(value);
            setError('');
          }}
        />
        {state &&
          (remote ? (
            <RemoteServers state={state} refresh={refresh} run={run} connect={connect} />
          ) : (
            <LocalServer state={state} refresh={setState} run={run} connect={connect} />
          ))}
      </fieldset>
      {pending && <p role="status">{pending}</p>}
      {error && (
        <p role="alert" className="feedback">
          {error}
        </p>
      )}
      <footer>
        In a workspace, press <kbd>Ctrl/Cmd + Shift + L</kbd> to return here.
      </footer>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Setup />);
