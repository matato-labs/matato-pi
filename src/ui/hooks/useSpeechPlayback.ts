import { useLayoutEffect, useState } from 'react';

import { maxPlaybackCharacters } from '../../shared/speech.ts';
import { useChatError } from '../components/chatError.tsx';
import { ApiError, responseError } from '../apiRequest.ts';

const openingCharacters = 240;

function chunkEnd(points: Array<string>, start: number) {
  const limit = start + (start === 0 ? openingCharacters : maxPlaybackCharacters);
  if (limit >= points.length) return points.length;

  const window = points.slice(start, limit);
  const endsSentence = (point: string, index: number) =>
    /[.!?。！？]/u.test(point) && /\s/u.test(points[start + index + 1] ?? '');
  const sentence =
    start === 0 ? window.findIndex(endsSentence) : window.findLastIndex(endsSentence);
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
    let finishSegment: (() => void) | undefined;

    function cancel() {
      controller.abort();
      // Pausing does not emit ended. Unblock the playback loop on teardown.
      finishSegment?.();
    }

    function releaseAudio() {
      const url = audio.getAttribute('src');
      if (!url) return;
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
    }

    function fail(error?: ApiError) {
      if (signal.aborted) return;
      cancel();
      setReply(null);
      reportError?.(
        error?.message ?? 'Could not play this reply. Try Listen again.',
        error?.status === 503,
      );
    }

    async function playChunks() {
      let ended = Promise.resolve();
      try {
        for (const chunk of chunks) {
          // Fetch during playback. Even a failed request must not cut off the current segment.
          const [next] = await Promise.allSettled([fetchAudio(chunk, signal), ended]);
          if (signal.aborted) return;
          if (next.status === 'rejected') throw next.reason;

          releaseAudio();
          audio.src = URL.createObjectURL(next.value);
          ended = new Promise<void>((resolve) => {
            finishSegment = resolve;
          });
          await audio.play();
          if (signal.aborted) return;
        }
        await ended;
        if (!signal.aborted) setReply(null);
      } catch (reason) {
        fail(reason instanceof ApiError ? reason : undefined);
      }
    }

    audio.onended = () => finishSegment?.();
    audio.onerror = () => fail();
    void playChunks();
    return () => {
      cancel();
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
