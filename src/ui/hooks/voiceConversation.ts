import type { SessionView } from '../apiTypes.ts';
import { maxVoicePromptCharacters, type VoiceReceipt } from '../../shared/speech.ts';
import { speakableText } from '../../shared/speakableText.ts';
import { api } from '../api.ts';
import { ApiError } from '../apiRequest.ts';
import { transcribeAudio } from './speechCapture.ts';
import { connectMicrophone } from './voiceMicrophone.ts';
import { VoicePlayback, watchVoiceOutput } from './voicePlayback.ts';

export type VoicePhase =
  | 'off'
  | 'consent'
  | 'starting'
  | 'listening'
  | 'recording'
  | 'transcribing'
  | 'muted'
  | 'disconnected'
  | 'error';

export type VoiceView = Pick<SessionView, 'status' | 'tool_running' | 'dialog' | 'queued_turns'>;

export type VoiceState = {
  phase: VoicePhase;
  processing: boolean;
  speaking: boolean;
  notice: string;
  turnId?: string;
};

export const voiceOff: VoiceState = {
  phase: 'off',
  processing: false,
  speaking: false,
  notice: '',
};

type Activation = {
  context: AudioContext;
  abort: AbortController;
};

type SpokenReply = {
  abort: AbortController;
  audio?: VoicePlayback;
  toolObserved: boolean;
};

function voiceError(error: Error | DOMException | undefined, fallback: string) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError')
    return 'Microphone access was denied. Allow microphone access for this app, then resume voice or keep typing.';
  if (error?.name === 'NotFoundError')
    return 'No microphone found. Connect a microphone and resume voice.';
  return error instanceof ApiError ? error.message : fallback;
}

function metric(name: string, start: number, end: number, toolObserved?: boolean) {
  if (end < start) return;
  const key = `matato.voice.${name}`;
  if (performance.getEntriesByName(key, 'measure').length >= 32) performance.clearMeasures(key);
  performance.measure(key, { start, end, detail: { toolObserved } });
}

const terminal = (status: VoiceReceipt['status']) =>
  ['completed', 'failed', 'cancelled', 'uncertain'].includes(status);

const interruptedTurn =
  'The bot turn was interrupted. Review the conversation before continuing with text.';
const uncertainTurn =
  'The bot turn has an uncertain outcome. Review the conversation before continuing with text.';

function microphoneProblem(view?: VoiceView) {
  if (view?.status === 'interrupted') return interruptedTurn;
  if (
    !navigator.mediaDevices?.getUserMedia ||
    typeof AudioContext === 'undefined' ||
    typeof AudioWorkletNode === 'undefined' ||
    !globalThis.crypto?.randomUUID
  )
    return 'Voice needs a supported browser on HTTPS or localhost. You can still type.';
  return '';
}

function transcriptProblem(text: string, view?: VoiceView) {
  if (view?.dialog) return 'Speech was not sent. Respond to the pending request first.';
  if (!text) return 'No speech recognized. Try speaking again.';
  if (text.length > maxVoicePromptCharacters)
    return 'The voice message is too long. Try a shorter message.';
  return '';
}

export function voiceInputPause(view: VoiceView | undefined, turnId?: string) {
  if (view?.dialog) return 'Listening paused';
  if (view?.status === 'interrupted') return 'Listening paused · Review the interrupted turn';
  if (view?.queued_turns?.some((turn) => turn.id === turnId))
    return 'Processing · Voice message queued';
  return '';
}

/** Own mic and playback for one conversation. Only the server can admit or execute turns. */
export class VoiceConversation {
  private state = voiceOff;
  private active?: Activation;
  private reply?: SpokenReply;
  private view?: VoiceView;
  private live = false;
  private visible = false;
  private unconfirmed?: string;

  constructor(
    private readonly id: string,
    private readonly publish: (state: VoiceState) => void,
  ) {}

  private update(patch: Partial<VoiceState>) {
    this.state = { ...this.state, ...patch };
    this.publish(this.state);
  }

  sync(view: VoiceView | undefined, live: boolean, visible: boolean) {
    this.view = view;
    this.live = live;
    this.visible = visible;
    if (!visible) {
      if (this.state.phase !== 'off') this.end();
      return;
    }
    if (!live) return this.disconnect();
    if (this.active && view?.status === 'interrupted') return this.fail(interruptedTurn);
    this.syncAgentActivity(view);
  }

  private syncAgentActivity(view?: VoiceView) {
    if (this.reply && (view?.dialog || view?.tool_running)) this.reply.toolObserved = true;
    if (view?.dialog && this.reply?.audio) this.stopReply();
    if (this.state.phase === 'recording' && voiceInputPause(view, this.state.turnId))
      this.update({ phase: 'listening' });
  }

  offer = () => {
    if (this.visible && this.state.phase === 'off') this.update({ phase: 'consent', notice: '' });
  };

  resume = () => {
    if (!this.visible || !this.live || this.active || this.state.phase === 'off') return;
    const problem = microphoneProblem(this.view);
    if (problem) return this.fail(problem);

    try {
      const active = {
        context: new AudioContext({ sampleRate: 48_000 }),
        abort: new AbortController(),
      };
      this.active = active;
      this.update({ phase: 'starting', notice: '' });
      void this.open(active);
    } catch {
      this.fail('Could not start voice audio. Check your audio device and try again.');
    }
  };

  private async open(active: Activation) {
    const {
      context,
      abort: { signal },
    } = active;
    try {
      await Promise.all([context.resume(), this.openMicrophone(active)]);
      signal.throwIfAborted();
      this.update({ phase: 'listening' });
    } catch (error) {
      if (!signal.aborted)
        this.fail(
          voiceError(
            error instanceof DOMException || error instanceof Error ? error : undefined,
            'Could not start the microphone. Check its permissions and resume voice.',
          ),
        );
    }
  }

  private async openMicrophone(active: Activation) {
    const {
      context,
      abort: { signal },
    } = active;
    if (this.unconfirmed) {
      const receipt = await this.reconcile(this.unconfirmed, signal);
      signal.throwIfAborted();
      this.unconfirmed = undefined;
      if (receipt.status === 'uncertain') throw new ApiError(uncertainTurn, 409);
      this.update({
        turnId: receipt.turn_id,
        notice:
          'Voice message found in this conversation. Check the chat for its status. Audio will not replay.',
      });
    }
    await connectMicrophone(context, signal, {
      canListen: () => !signal.aborted && this.canListen(),
      speechStart: (at) => {
        this.stopReply(at);
        this.update({ phase: 'recording' });
      },
      utterance: (audio, endedAt) => void this.submit(audio, endedAt, active),
      failed: (message) => {
        if (!signal.aborted) this.fail(message);
      },
    });
  }

  private async reconcile(id: string, active: AbortSignal) {
    try {
      return await api.voiceReceipt(
        this.id,
        id,
        false,
        AbortSignal.any([active, AbortSignal.timeout(8000)]),
      );
    } catch {
      throw new ApiError(
        'Could not confirm the last voice message. Matato Pi did not resend it. Check the chat before starting again.',
        409,
      );
    }
  }

  private canListen() {
    return (
      (this.state.phase === 'listening' || this.state.phase === 'recording') &&
      !voiceInputPause(this.view, this.state.turnId)
    );
  }

  private async submit(audio: Blob, endedAt: number, active: Activation) {
    const { signal } = active.abort;
    if (!this.canListen() || signal.aborted) return;
    this.update({ phase: 'transcribing', notice: '' });
    try {
      const message = await transcribeAudio(
        audio,
        AbortSignal.any([signal, AbortSignal.timeout(65_000)]),
      );
      signal.throwIfAborted();
      const problem = transcriptProblem(message, this.view);
      if (problem) return this.update({ phase: 'listening', notice: problem });
      await this.admit(message, endedAt, active);
    } catch (error) {
      if (!signal.aborted) this.submissionFailed(error instanceof Error ? error : undefined);
    }
  }

  private async admit(message: string, endedAt: number, active: Activation) {
    const { signal } = active.abort;
    const utterance = crypto.randomUUID();
    this.unconfirmed = utterance;
    const receipt = await api.submitVoice(
      this.id,
      utterance,
      message,
      AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    );
    signal.throwIfAborted();
    this.unconfirmed = undefined;
    this.update({ phase: 'listening', turnId: receipt.turn_id });
    void this.answer(utterance, receipt, endedAt, active);
  }

  private submissionFailed(error?: Error) {
    if (error instanceof ApiError && error.status < 500 && error.status !== 408)
      this.unconfirmed = undefined;

    this.fail(
      this.unconfirmed
        ? 'Voice delivery was not confirmed. Resume voice to check the message without resending it.'
        : voiceError(error, 'Voice transcription failed. Check Settings → Voice and try again.'),
    );
  }

  private async answer(
    utterance: string,
    receipt: VoiceReceipt,
    endedAt: number,
    active: Activation,
  ) {
    const reply: SpokenReply = {
      abort: new AbortController(),
      toolObserved: Boolean(this.view?.dialog || this.view?.tool_running),
    };
    this.reply = reply;
    this.update({ processing: true });
    const { signal } = reply.abort;
    try {
      const result = await this.readAnswer(utterance, receipt, signal);
      signal.throwIfAborted();
      await this.playAnswer(result, endedAt, active.context, reply);
    } catch (error) {
      if (!signal.aborted)
        this.fail(
          voiceError(
            error instanceof Error ? error : undefined,
            'Could not read or play the reply. Check the conversation and resume voice to try another message.',
          ),
        );
    } finally {
      if (this.reply === reply) {
        this.reply = undefined;
        this.update({ processing: false, speaking: false });
      }
    }
  }

  private async playAnswer(
    result: VoiceReceipt,
    endedAt: number,
    context: AudioContext,
    reply: SpokenReply,
  ) {
    if (result.status === 'uncertain') return this.fail(uncertainTurn);
    if (result.status !== 'completed')
      return this.fail(
        'The bot did not finish this voice turn. Check the conversation before trying again.',
      );
    const text = speakableText(result.reply ?? '');
    if (text && !this.view?.dialog) await this.play(text, endedAt, context, reply);
  }

  private async readAnswer(utterance: string, receipt: VoiceReceipt, signal: AbortSignal) {
    let next = receipt;
    while (!terminal(next.status)) {
      next = await api.voiceReceipt(
        this.id,
        utterance,
        true,
        AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      );
      if (next.turn_id !== receipt.turn_id) throw new Error('Voice receipt changed');
    }
    return next;
  }

  private async play(text: string, endedAt: number, context: AudioContext, reply: SpokenReply) {
    const audio = new VoicePlayback(context);
    reply.audio = audio;
    await audio.play(
      text,
      () => this.update({ speaking: true, processing: false }),
      (output) => {
        if (this.active?.context === context)
          metric('first-output', endedAt, output, reply.toolObserved);
      },
    );
  }

  stopReply = (interruptedAt = performance.now()) => {
    if (!this.reply) return;
    const active = this.active;
    const outputCut = this.dropReply();
    if (active && outputCut != null) {
      metric('source-stop', interruptedAt, performance.now());
      watchVoiceOutput(active.context, outputCut, active.abort.signal, (at) =>
        metric('output-stop', interruptedAt, at),
      );
    }
    this.update({
      processing: false,
      speaking: false,
      notice: 'Reply audio stopped. Bot turns and tool actions are not canceled.',
    });
  };

  private dropReply() {
    const reply = this.reply;
    this.reply = undefined;
    reply?.abort.abort();
    return reply?.audio?.stop();
  }

  private release() {
    this.dropReply();
    const active = this.active;
    this.active = undefined;
    active?.abort.abort();
    if (active) void active.context.close().catch(() => {});
  }

  private pause(phase: VoicePhase, notice: string) {
    this.release();
    this.update({ phase, notice, processing: false, speaking: false });
  }

  private fail(message: string) {
    this.pause('error', message);
  }

  mute = () =>
    this.pause(
      'muted',
      this.unconfirmed ? 'Voice is muted. Resume to check whether the last message was sent.' : '',
    );

  disconnect = () => {
    if (['off', 'consent', 'disconnected', 'muted'].includes(this.state.phase)) return;
    this.pause(
      'disconnected',
      'Voice disconnected. No voice message will be resent and no reply audio will replay.',
    );
  };

  end = () => {
    this.dispose();
    this.publish(this.state);
  };

  dispose = () => {
    this.release();
    this.unconfirmed = undefined;
    this.state = voiceOff;
  };
}
