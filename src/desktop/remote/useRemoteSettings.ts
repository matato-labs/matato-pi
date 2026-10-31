import { useEffect, useState, type FormEvent } from 'react';

import type { RemoteConnection, RemoteState } from '../remoteContract.js';

export function useRemoteSettings() {
  const bridge = window.remoteManager;
  const [state, setState] = useState<RemoteState>();
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState('');
  const [origin, setOrigin] = useState('');

  useEffect(() => {
    if (!bridge) return;
    let disposed = false;
    const refresh = () => {
      void bridge.state().then(
        (value) => {
          if (!disposed) setState(value);
        },
        () => {
          if (!disposed) setFailure('Could not read desktop connections. Reopen Remote settings.');
        },
      );
    };
    refresh();
    const timer = setInterval(refresh, 1000);

    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [bridge]);

  async function action(run: () => Promise<RemoteState>, message = '') {
    setBusy(true);
    setFailure('');
    setNotice('');
    try {
      const value = await run();
      setState(value);
      if (!value.error) setNotice(message);

      return !value.error;
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'The operation failed. Try again.');

      return false;
    } finally {
      setBusy(false);
    }
  }

  function clearForm() {
    setEditing(undefined);
    setName('');
    setOrigin('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!bridge) return;
    const saved = await action(
      () => bridge.save({ id: editing, name, origin }),
      'Connection saved.',
    );
    if (saved) clearForm();
  }

  function edit(remote: RemoteConnection) {
    setEditing(remote.id);
    setName(remote.name);
    setOrigin(remote.origin);
    setNotice('');
    document.getElementById('remote-name')?.focus();
  }

  return {
    bridge,
    state,
    failure,
    notice,
    disabled: busy || Boolean(state?.pendingId),
    busy,
    editing,
    name,
    origin,
    setName,
    setOrigin,
    action,
    save,
    edit,
    clearForm,
  };
}

export type RemoteSettingsModel = ReturnType<typeof useRemoteSettings>;
