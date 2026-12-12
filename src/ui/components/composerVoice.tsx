import { useLayoutEffect, useRef } from 'react';

import {
  AudioLines,
  LoaderCircle,
  Mic,
  MicOff,
  PhoneOff,
  Settings,
  Square,
  VolumeX,
  X,
} from 'lucide-react';

import type { SessionView } from '../apiTypes.ts';
import type { useDictation } from '../hooks/useDictation.ts';
import {
  voiceInputPause,
  type VoiceConversation,
  type VoiceState,
} from '../hooks/voiceConversation.ts';
import { Action, ActionLink } from './actions.tsx';
import { activeStatus } from './transcript.tsx';

export type LiveVoice = { state: VoiceState; voice: VoiceConversation; live: boolean };

const states = {
  idle: { label: 'Dictate', icon: Mic, message: 'Dictation sends audio to your speech provider.' },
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

function DictationAction({ dictation }: { dictation: ReturnType<typeof useDictation> }) {
  const { phase } = dictation;
  const { label, icon, message } = states[phase];
  return (
    <>
      <span className="sr-only" id="dictation-status" role="status">
        {message}
      </span>
      <Action
        label={label}
        icon={icon}
        iconOnly
        appearance={phase === 'recording' ? 'danger' : 'quiet'}
        className="shrink-0 [&>span]:hidden"
        title={message}
        aria-describedby="dictation-status"
        aria-busy={phase === 'requesting' || phase === 'transcribing'}
        onClick={dictation.toggleRecording}
      />
      {phase !== 'idle' && (
        <Action
          label="Cancel dictation"
          icon={X}
          iconOnly
          className="shrink-0 [&>span]:hidden"
          onClick={dictation.cancel}
        />
      )}
    </>
  );
}

export function voicePanelOpen(liveVoice?: LiveVoice) {
  return Boolean(liveVoice && liveVoice.state.phase !== 'off');
}

export function VoiceComposerActions({
  liveVoice,
  dictation,
}: {
  liveVoice?: LiveVoice;
  dictation: ReturnType<typeof useDictation>;
}) {
  if (voicePanelOpen(liveVoice)) return null;
  return (
    <>
      <DictationAction dictation={dictation} />
      {liveVoice && (
        <Action
          label="Open live voice"
          icon={AudioLines}
          iconOnly
          onClick={liveVoice.voice.offer}
        />
      )}
    </>
  );
}

const phaseLabel: Record<VoiceState['phase'], string> = {
  off: '',
  consent: '',
  starting: 'Starting microphone…',
  listening: 'Listening',
  recording: 'Listening to your message…',
  transcribing: 'Processing speech…',
  muted: 'Muted · Microphone and audio off',
  disconnected: 'Disconnected · Microphone and audio off',
  error: 'Voice paused · Microphone and audio off',
};

function voiceStatus(state: VoiceState, view: SessionView) {
  if (state.speaking) return 'Speaking';
  if (state.phase !== 'listening') return phaseLabel[state.phase];
  const paused = voiceInputPause(view, state.turnId);
  if (paused) return paused;
  if (state.processing) return 'Processing · Speak to interrupt audio';
  return 'Listening';
}

function botStatus(view: SessionView) {
  if (view.dialog)
    return 'Bot needs a response. Use the controls above. Speech does not answer this request.';
  if (view.tool_running) return 'A bot tool is running. Voice controls do not stop it.';
  if (activeStatus(view.status)) return 'Bot turn active. Voice controls do not stop it.';
  if (view.status === 'interrupted')
    return 'The previous bot turn was interrupted. Actions may already have run.';
  return '';
}

function VoiceDetails({
  liveVoice: { state, live },
  view,
}: {
  liveVoice: LiveVoice;
  view: SessionView;
}) {
  const bot = botStatus(view);
  if (state.phase === 'consent')
    return (
      <p className="text-muted">
        OpenAI receives recordings of spoken messages and text of bot replies. Spoken messages
        appear in this chat. Matato Pi does not save recordings.
      </p>
    );
  return (
    <div role="status" className="text-muted">
      <p>{voiceStatus(state, view)}</p>
      {state.notice && <p>{state.notice}</p>}
      {state.phase === 'disconnected' && live && (
        <p>Connection restored. Resume voice to continue.</p>
      )}
      {bot && <p>{bot}</p>}
    </div>
  );
}

function VoiceButtons({
  liveVoice: { state, voice, live },
  onEnd,
  focus,
}: {
  liveVoice: LiveVoice;
  onEnd: () => void;
  focus: () => void;
}) {
  const consent = state.phase === 'consent';
  const canResume = ['consent', 'muted', 'disconnected', 'error'].includes(state.phase);
  const hasReply = state.processing || state.speaking;
  return (
    <div className="flex flex-wrap items-center justify-end gap-1">
      {canResume ? (
        <Action
          label={consent ? 'Start voice' : 'Resume voice'}
          appearance="primary"
          icon={Mic}
          disabled={!live}
          onClick={() => {
            focus();
            voice.resume();
          }}
        />
      ) : (
        <Action
          label="Mute voice"
          icon={MicOff}
          onClick={() => {
            focus();
            voice.mute();
          }}
        />
      )}
      {hasReply && (
        <Action
          label="Stop reply audio"
          icon={VolumeX}
          onClick={() => {
            focus();
            voice.stopReply();
          }}
        />
      )}
      {state.phase === 'error' && (
        <ActionLink label="Voice settings" icon={Settings} to="/settings/voice" />
      )}
      <Action
        label={consent ? 'Cancel voice' : 'End voice'}
        icon={consent ? X : PhoneOff}
        onClick={() => {
          voice.end();
          onEnd();
        }}
      />
    </div>
  );
}

export function ComposerVoicePanel({
  liveVoice,
  view,
  onEnd,
}: {
  liveVoice?: LiveVoice;
  view: SessionView;
  onEnd: () => void;
}) {
  if (!liveVoice || liveVoice.state.phase === 'off') return null;
  return <VoicePanel liveVoice={liveVoice} view={view} onEnd={onEnd} />;
}

function VoicePanel({
  liveVoice,
  view,
  onEnd,
}: {
  liveVoice: LiveVoice;
  view: SessionView;
  onEnd: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const focus = () => heading.current?.focus();
  useLayoutEffect(focus, []);

  return (
    <section
      aria-labelledby="live-voice-title"
      className="mb-2 grid gap-2 rounded-lg bg-base-200 px-3 py-2 sm:grid-cols-[1fr_auto] sm:items-center"
    >
      <div className="min-w-0 text-sm wrap-anywhere">
        <h2 id="live-voice-title" ref={heading} tabIndex={-1} className="font-medium">
          Live voice
        </h2>
        <VoiceDetails liveVoice={liveVoice} view={view} />
      </div>
      <VoiceButtons liveVoice={liveVoice} onEnd={onEnd} focus={focus} />
    </section>
  );
}
