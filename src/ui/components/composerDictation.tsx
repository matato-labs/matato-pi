import { LoaderCircle, Mic, Settings, Square, X } from 'lucide-react';

import type { useDictation } from '../hooks/useDictation.ts';
import { Action, ActionLink } from './actions.tsx';

type DictationProps = { dictation: ReturnType<typeof useDictation> };

const disclosure = 'Dictation sends audio to your speech provider.';

const states = {
  idle: { label: 'Dictate', icon: Mic, message: disclosure },
  requesting: {
    label: 'Waiting for microphone',
    icon: Mic,
    message: 'Waiting for microphone access…',
  },
  recording: {
    label: 'Stop recording',
    icon: Square,
    message: 'Recording · Stops after 2 minutes',
  },
  transcribing: { label: 'Transcribing', icon: LoaderCircle, message: 'Transcribing audio…' },
};

export function DictationAction({ dictation }: DictationProps) {
  const { phase } = dictation;
  const { label, icon } = states[phase];
  return (
    <Action
      label={label}
      icon={icon}
      iconOnly
      appearance={phase === 'recording' ? 'danger' : 'quiet'}
      className="shrink-0 [&>span]:hidden"
      aria-describedby="dictation-status"
      aria-busy={phase === 'requesting' || phase === 'transcribing'}
      onClick={phase === 'recording' ? dictation.stop : () => void dictation.start()}
    />
  );
}

export function DictationFeedback({ dictation }: DictationProps) {
  return (
    <>
      <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted">
        <p id="dictation-status" role="status">
          {states[dictation.phase].message}
        </p>
        {dictation.phase !== 'idle' && (
          <Action label="Cancel dictation" icon={X} onClick={dictation.cancel} />
        )}
      </div>
      {dictation.error && (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-sm text-error">
            {dictation.error}
          </p>
          {dictation.needsSettings && (
            <ActionLink
              label="Open speech settings"
              icon={Settings}
              to="/settings?section=secrets"
            />
          )}
        </div>
      )}
    </>
  );
}
