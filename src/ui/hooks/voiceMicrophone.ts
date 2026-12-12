import captureModule from './voiceCaptureWorklet.ts?worker&url';
import type { CaptureFrame } from './voiceCaptureWorklet.ts';

const preRollMs = 240;
const onsetMs = 130;
const silenceMs = 550;
const maxUtteranceMs = 30_000;

function wave(frames: Array<CaptureFrame>, rate: number) {
  const size = frames.reduce((sum, frame) => sum + frame.pcm.byteLength, 0);
  const header = new DataView(new ArrayBuffer(44));
  header.setUint32(0, 0x52494646); // RIFF
  header.setUint32(4, size + 36, true);
  header.setUint32(8, 0x57415645); // WAVE
  header.setUint32(12, 0x666d7420); // fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, 1, true); // mono
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461); // data
  header.setUint32(40, size, true);
  return new Blob([header, ...frames.map(({ pcm }) => pcm)], { type: 'audio/wav' });
}

interface CaptureEvents {
  canListen: () => boolean;
  speechStart: (at: number) => void;
  utterance: (audio: Blob, endedAt: number) => void;
  failed: (message: string) => void;
}

/** Operate on fixed-duration frames. Keep only a short pre-roll until speech is detected. */
function detectSpeech(rate: number, events: CaptureEvents) {
  const frames: Array<CaptureFrame> = [];
  let onset = 0;
  let silence = 0;
  let speaking = false;
  let lastVoice = 0;
  let floor = 0.004;

  function reset() {
    frames.length = 0;
    onset = silence = 0;
    speaking = false;
  }

  function isVoiced(frame: CaptureFrame, now: number) {
    if (frame.level >= Math.max(0.014, floor * 3)) {
      lastVoice = now;
      return true;
    }
    if (!speaking) floor = Math.min(0.035, floor * 0.98 + frame.level * 0.02);
    return false;
  }

  function detectOnset(voiced: boolean, duration: number, now: number) {
    if (frames.length * duration > preRollMs) frames.shift();
    onset = voiced ? onset + duration : 0;
    if (onset < onsetMs) return false;
    speaking = true;
    events.speechStart(Math.max(0, now - onset + duration));
    return true;
  }

  function finish(duration: number) {
    // Keep a small tail for recognition, not the full silence used for endpoint detection.
    if (silence >= silenceMs) frames.splice(-Math.floor((silenceMs - 180) / duration));
    const audio = wave(frames, rate);
    reset();
    events.utterance(audio, lastVoice);
  }

  return (frame: CaptureFrame) => {
    if (!events.canListen()) return reset();
    const duration = (frame.pcm.length / rate) * 1000;
    const now = performance.now();
    const voiced = isVoiced(frame, now);

    frames.push(frame);
    if (!speaking && !detectOnset(voiced, duration, now)) return;
    silence = voiced ? 0 : silence + duration;
    if (silence >= silenceMs || frames.length * duration >= maxUtteranceMs) finish(duration);
  };
}

/** Once granted, the microphone is scoped to the current voice activation. */
export async function connectMicrophone(
  context: AudioContext,
  signal: AbortSignal,
  events: CaptureEvents,
) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
    },
  });
  const tracks = stream.getTracks();
  let input: MediaStreamAudioSourceNode | undefined;
  let worklet: AudioWorkletNode | undefined;

  function close() {
    for (const track of tracks) {
      track.onended = null;
      track.stop();
    }
    input?.disconnect();
    if (worklet) {
      worklet.port.onmessage = null;
      worklet.port.close();
      worklet.disconnect();
    }
  }

  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', close, { once: true });
    for (const track of tracks)
      track.onended = () =>
        events.failed('The microphone disconnected. Reconnect it and resume voice.');
    await context.audioWorklet.addModule(captureModule);
    signal.throwIfAborted();
    input = context.createMediaStreamSource(stream);
    worklet = new AudioWorkletNode(context, 'matato-voice-capture', { channelCount: 1 });
    const accept = detectSpeech(context.sampleRate, events);
    worklet.port.onmessage = ({ data }: MessageEvent<CaptureFrame>) => accept(data);
    worklet.onprocessorerror = () =>
      events.failed('Microphone capture stopped. Resume voice to try again.');
    input.connect(worklet).connect(context.destination);
  } catch (error) {
    signal.removeEventListener('abort', close);
    close();
    throw error;
  }
}
