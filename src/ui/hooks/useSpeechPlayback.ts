import { useLayoutEffect, useRef, useState } from 'react';

import { maxGroqPlaybackCharacters, maxPlaybackCharacters } from '../../shared/speech.ts';
import { api } from '../api.ts';
import { useChatError } from '../components/chatError.tsx';
import { ApiError, responseError } from '../apiRequest.ts';

interface Playback {
  id: string;
  controller: AbortController;
  audio: HTMLAudioElement;
  chunks: Generator<string> | Promise<Generator<string>>;
  url?: string;
}

function chunkEnd(points: Array<string>, start: number, size: number) {
  const limit = start + size;
  if (limit >= points.length) return points.length;

  const window = points.slice(start, limit);
  const sentence = window.findLastIndex(
    (point, index) => /[.!?。！？]/u.test(point) && /\s/u.test(points[start + index + 1] ?? ''),
  );
  if (sentence >= 0) return start + sentence + 1;

  const word = window.findLastIndex((point) => /\s/u.test(point));
  return word < 0 ? limit : start + word + 1;
}

// The API limit counts Unicode code points, not UTF-16 code units. Prefer complete
// sentences, then complete words. A single oversized word still makes progress.
function* speechChunks(text: string, size: number) {
  const points = Array.from(text);
  let start = 0;
  while (start < points.length) {
    const end = chunkEnd(points, start, size);
    const chunk = points.slice(start, end).join('').trim();
    start = end;
    if (chunk) yield chunk;
  }
}

function playbackChunks(text: string, signal: AbortSignal) {
  if (text.length <= maxGroqPlaybackCharacters)
    return speechChunks(text, maxGroqPlaybackCharacters);
  return api
    .voiceSettings(signal)
    .then(({ voice }) =>
      speechChunks(
        text,
        voice.ttsProvider === 'groq' ? maxGroqPlaybackCharacters : maxPlaybackCharacters,
      ),
    );
}

function releaseAudio(playback: Playback) {
  if (!playback.url) return;
  URL.revokeObjectURL(playback.url);
  playback.url = undefined;
}

function dispose(playback: Playback | null) {
  if (!playback) return;
  playback.controller.abort();
  playback.audio.onended = null;
  playback.audio.onerror = null;
  playback.audio.pause();
  playback.audio.removeAttribute('src');
  releaseAudio(playback);
}

async function fetchAudio(text: string, signal: AbortSignal) {
  const response = await fetch('/api/ui/speech/playback', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { Accept: 'audio/*', 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    signal,
  });
  if (!response.ok) throw responseError(await response.text(), response.status);
  return response.blob();
}

/** A transcript owns one player. The conversation's session key also scopes its cleanup. */
export function useSpeechPlayback(visible: boolean) {
  const current = useRef<Playback | null>(null);
  const [activeId, setActiveId] = useState('');
  const reportError = useChatError();

  useLayoutEffect(() => {
    if (!visible) setActiveId('');

    return () => {
      dispose(current.current);
      current.current = null;
    };
  }, [visible]);

  function stop() {
    dispose(current.current);
    current.current = null;
    setActiveId('');
  }

  function fail(playback: Playback, error?: ApiError) {
    if (current.current !== playback) return;
    stop();
    reportError?.(
      error?.message ?? 'Could not play this reply. Try Listen again.',
      error?.status === 503,
    );
  }

  async function playNext(playback: Playback) {
    if (current.current !== playback) return;
    releaseAudio(playback);
    try {
      if (playback.chunks instanceof Promise) playback.chunks = await playback.chunks;
      if (current.current !== playback) return;
      const chunk = playback.chunks.next();
      if (chunk.done) return stop();
      const blob = await fetchAudio(chunk.value, playback.controller.signal);
      if (current.current !== playback) return;
      playback.url = URL.createObjectURL(blob);
      playback.audio.src = playback.url;
      await playback.audio.play();
    } catch (reason) {
      fail(playback, reason instanceof ApiError ? reason : undefined);
    }
  }

  function toggle(id: string, text: string) {
    if (!visible) return;

    const wasPlaying = current.current?.id === id;
    stop();
    if (wasPlaying) return;

    const controller = new AbortController();
    const playback = {
      id,
      controller,
      audio: new Audio(),
      chunks: playbackChunks(text, controller.signal),
    };
    current.current = playback;
    playback.audio.onended = () => void playNext(playback);
    playback.audio.onerror = () => fail(playback);
    setActiveId(id);
    void playNext(playback);
  }

  return { activeId, toggle };
}
