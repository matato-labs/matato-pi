import { useLayoutEffect, useRef, useState } from 'react';

import { maxRecordingBytes, maxRecordingSeconds } from '../../shared/speech.ts';
import { useChatError } from '../components/chatError.tsx';
import { ApiError, responseError } from '../apiRequest.ts';

class RecordingError extends Error {}

type Phase = 'idle' | 'requesting' | 'recording' | 'transcribing';

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

/** Release the microphone on every exit, including a late permission grant after navigation. */
async function recordAudio(signal: AbortSignal, ready: (stop: () => void) => void): Promise<Blob> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new RecordingError('Dictation needs a supported browser on HTTPS or localhost.');
  }

  const mimeType = ['audio/webm', 'audio/mp4', 'audio/ogg'].find((type) =>
    MediaRecorder.isTypeSupported(type),
  );
  if (!mimeType) throw new RecordingError('This browser cannot record a supported audio format.');

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream, { mimeType });
    return await collectAudio(recorder, signal, ready);
  } finally {
    stopTracks(stream);
  }
}

function collectAudio(
  recorder: MediaRecorder,
  signal: AbortSignal,
  ready: (stop: () => void) => void,
) {
  const chunks: Array<Blob> = [];
  let bytes = 0;
  const stop = () => {
    if (recorder.state !== 'inactive') recorder.stop();
  };

  let abort: () => void;
  const timeout = window.setTimeout(stop, maxRecordingSeconds * 1000);
  return new Promise<Blob>((resolve, reject) => {
    abort = () => reject(new DOMException('Canceled', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    recorder.onerror = () => reject(new RecordingError('Recording failed. Try dictating again.'));
    recorder.ondataavailable = ({ data }) => {
      bytes += data.size;
      if (bytes > maxRecordingBytes) {
        reject(new RecordingError('Recording exceeds 10 MiB. Dictate a shorter message.'));
      } else if (data.size) chunks.push(data);
    };
    recorder.onstop = () => {
      if (bytes) resolve(new Blob(chunks, { type: recorder.mimeType }));
      else reject(new RecordingError('No audio was recorded. Try dictating again.'));
    };
    recorder.start(1000);
    ready(stop);
  }).finally(() => {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
    stop();
  });
}

async function transcribe(audio: Blob, signal: AbortSignal) {
  const response = await fetch('/api/ui/speech/transcriptions', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { Accept: 'application/json', 'Content-Type': audio.type },
    body: audio,
    signal,
  });
  if (!response.ok) throw responseError(await response.text(), response.status);
  const result = (await response.json()) as { text?: string };
  const text = typeof result?.text === 'string' ? result.text.trim() : '';
  if (!text) throw new RecordingError('No speech was recognized. Try dictating again.');
  return text;
}

function dictationError(error: Error) {
  if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
    return 'Microphone access was denied. Allow microphone access to use dictation.';
  }
  if (error.name === 'NotFoundError')
    return 'No microphone found. Connect a microphone and try again.';
  if (error instanceof RecordingError || error instanceof ApiError) return error.message;
  return 'Dictation failed. Check your connection and microphone, then try again.';
}

export function useDictation(appendTranscript: (text: string) => void, visible: boolean) {
  const [phase, setPhase] = useState<Phase>('idle');
  const reportError = useChatError();
  const active = useRef<AbortController | null>(null);
  const stopRecording = useRef<(() => void) | null>(null);

  const cancel = () => {
    active.current?.abort();
    active.current = null;
    stopRecording.current = null;
    setPhase('idle');
  };

  useLayoutEffect(() => {
    if (!visible) cancel();
    window.addEventListener('pagehide', cancel);
    return () => {
      window.removeEventListener('pagehide', cancel);
      active.current?.abort();
    };
  }, [visible]);

  const start = async () => {
    if (!visible || active.current) return;
    const operation = new AbortController();
    const { signal } = operation;
    active.current = operation;
    setPhase('requesting');
    try {
      const audio = await recordAudio(signal, (stop) => {
        stopRecording.current = stop;
        setPhase('recording');
      });
      signal.throwIfAborted();
      setPhase('transcribing');
      const text = await transcribe(audio, signal);
      signal.throwIfAborted();
      appendTranscript(text);
    } catch (cause) {
      if (signal.aborted) return;
      const error = cause instanceof DOMException || cause instanceof Error ? cause : new Error();
      reportError?.(dictationError(error), error instanceof ApiError && error.status === 503);
    }
    active.current = null;
    stopRecording.current = null;
    setPhase('idle');
  };

  return {
    phase,
    start,
    stop: () => stopRecording.current?.(),
    cancel,
  };
}
