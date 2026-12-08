import { useLayoutEffect, useState } from 'react';

import { maxPlaybackCharacters } from '../../shared/speech.ts';
import { useChatError } from '../components/chatError.tsx';
import { ApiError, responseError } from '../apiRequest.ts';

function chunkEnd(points: Array<string>, start: number) {
  const limit = start + maxPlaybackCharacters;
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
function* speechChunks(text: string) {
  const points = Array.from(text);
  let start = 0;
  while (start < points.length) {
    const end = chunkEnd(points, start);
    const chunk = points.slice(start, end).join('').trim();
    start = end;
    if (chunk) yield chunk;
  }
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
  const [reply, setReply] = useState<{ id: string; text: string } | null>(null);
  const reportError = useChatError();

  useLayoutEffect(() => {
    if (!reply) return;
    if (!visible) return setReply(null);

    const controller = new AbortController();
    const { signal } = controller;
    const audio = new Audio();
    const chunks = speechChunks(reply.text);

    function releaseAudio() {
      const url = audio.getAttribute('src');
      if (!url) return;
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
    }

    function fail(error?: ApiError) {
      if (signal.aborted) return;
      setReply(null);
      reportError?.(
        error?.message ?? 'Could not play this reply. Try Listen again.',
        error?.status === 503,
      );
    }

    async function playNext() {
      if (signal.aborted) return;
      releaseAudio();
      try {
        const chunk = chunks.next();
        if (chunk.done) return setReply(null);
        const blob = await fetchAudio(chunk.value, signal);
        if (signal.aborted) return;
        audio.src = URL.createObjectURL(blob);
        await audio.play();
      } catch (reason) {
        fail(reason instanceof ApiError ? reason : undefined);
      }
    }

    audio.onended = () => void playNext();
    audio.onerror = () => fail();
    void playNext();
    return () => {
      controller.abort();
      audio.onended = audio.onerror = null;
      audio.pause();
      releaseAudio();
    };
  }, [visible, reply, reportError]);

  function toggle(id: string, text: string) {
    if (visible) setReply((current) => (current?.id === id ? null : { id, text }));
  }

  return { activeId: reply?.id ?? '', toggle };
}
