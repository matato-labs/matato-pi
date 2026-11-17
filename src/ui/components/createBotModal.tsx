import { useEffect, useRef, useState } from 'react';

import { X } from 'lucide-react';
import { useLocation, useNavigate, type Location } from 'react-router-dom';

import { api } from '../api.ts';
import { AgentForm } from '../screens/agents.tsx';

import { Action } from './actions.tsx';
import { useResource } from './common.tsx';

export function CreateBotModal() {
  const dialog = useRef<HTMLDialogElement>(null);
  // Capture before the commit applies background inert and the form's autoFocus.
  const [trigger] = useState(() => document.activeElement);
  const navigate = useNavigate();
  const location = useLocation();
  const background = (location.state as { backgroundLocation?: Location } | null)
    ?.backgroundLocation;
  const models = useResource(api.models);
  const close = () => {
    if (dialog.current?.querySelector('fieldset:disabled')) return;
    if (background) navigate(-1);
    else navigate('/', { replace: true });
  };

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();

    return () => {
      node.close();
      if (trigger instanceof HTMLElement) requestAnimationFrame(() => trigger.focus());
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="new-agent-form-title"
      className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-xl bg-base-100 p-5 text-base-content shadow-xl backdrop:bg-black/40 sm:p-8"
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="absolute top-3 right-3">
        <Action label="Close bot creation" icon={X} iconOnly onClick={close} />
      </div>
      <AgentForm
        models={models.value?.models ?? []}
        modelsError={models.error}
        reload={() => {}}
        inline
        onCancel={close}
      />
    </dialog>
  );
}
