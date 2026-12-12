import { maxSpeechPcmBytes, speechPcmRate, speechPcmType } from '../../shared/speech.ts';
import { responseError } from '../apiRequest.ts';
import { speechChunks } from './speechChunks.ts';

const blockBytes = (speechPcmRate * 2) / 10;
const maxLead = 0.35;

function wait(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

class PcmBlocks {
  private buffer = new Uint8Array(blockBytes);
  private offset = 0;

  *append(value: Uint8Array) {
    for (let start = 0; start < value.length;) {
      const size = Math.min(this.buffer.length - this.offset, value.length - start);
      this.buffer.set(value.subarray(start, start + size), this.offset);
      start += size;
      this.offset += size;
      if (this.offset !== this.buffer.length) continue;
      yield this.buffer;
      this.buffer = new Uint8Array(blockBytes);
      this.offset = 0;
    }
  }

  tail() {
    return this.buffer.subarray(0, this.offset);
  }
}

async function* readPcm(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxSpeechPcmBytes) throw new Error('Voice audio exceeds its limit');
    yield value;
  }
  if (!bytes || bytes % 2) throw new Error('Incomplete voice audio');
}

async function* pcmBlocks(text: string, signal: AbortSignal) {
  const response = await fetch('/api/ui/speech/live-playback', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    signal,
    headers: { Accept: speechPcmType, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!response.ok) throw responseError(await response.text(), response.status);
  if (!response.body || response.headers.get('content-type') !== speechPcmType)
    throw new Error('Unsupported voice audio');

  const reader = response.body.getReader();
  const packed = new PcmBlocks();
  try {
    for await (const bytes of readPcm(reader)) yield* packed.append(bytes);
    const tail = packed.tail();
    if (tail.length) yield tail;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** Measure when the browser reports that a sample reached its output device. */
export function watchVoiceOutput(
  context: AudioContext,
  time: number,
  signal: AbortSignal,
  reached: (at: number) => void,
) {
  const deadline = performance.now() + 2000;
  function check() {
    if (signal.aborted || context.state !== 'running' || performance.now() > deadline) return;
    const timestamp = context.getOutputTimestamp?.();
    if (
      timestamp?.contextTime !== undefined &&
      timestamp.performanceTime &&
      timestamp.contextTime >= time
    ) {
      reached(timestamp.performanceTime - (timestamp.contextTime - time) * 1000);
      return;
    }
    window.requestAnimationFrame(check);
  }
  check();
}

export class VoicePlayback {
  private readonly controller = new AbortController();
  private readonly sources = new Set<AudioBufferSourceNode>();
  private next = 0;
  private voiced = false;

  constructor(private readonly context: AudioContext) {}

  async play(text: string, speaking: () => void, output: (at: number) => void) {
    for (const phrase of speechChunks(text)) await this.playPhrase(phrase, speaking, output);
    while (this.sources.size) await wait(25, this.controller.signal);
  }

  private async playPhrase(phrase: string, speaking: () => void, output: (at: number) => void) {
    const { signal } = this.controller;
    for await (const bytes of pcmBlocks(phrase, signal)) {
      await this.reserve();
      signal.throwIfAborted();
      this.schedule(bytes, speaking, output);
    }
  }

  private async reserve() {
    while (this.next > this.context.currentTime + maxLead) await wait(25, this.controller.signal);
  }

  private schedule(bytes: Uint8Array, speaking: () => void, output: (at: number) => void) {
    const audio = this.context.createBuffer(1, bytes.byteLength / 2, speechPcmRate);
    const data = audio.getChannelData(0);
    const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let nonSilent = -1;
    for (let i = 0; i < data.length; i++) {
      data[i] = pcm.getInt16(i * 2, true) / 32768;
      if (nonSilent === -1 && Math.abs(data[i]!) > 0.003) nonSilent = i;
    }

    const node = this.context.createBufferSource();
    node.buffer = audio;
    node.connect(this.context.destination);
    this.sources.add(node);
    node.onended = () => {
      node.disconnect();
      this.sources.delete(node);
    };
    const start = Math.max(this.next, this.context.currentTime + 0.025);
    node.start(start);
    this.next = start + audio.duration;
    if (!this.voiced && nonSilent >= 0) {
      this.voiced = true;
      speaking();
      watchVoiceOutput(
        this.context,
        start + nonSilent / speechPcmRate,
        this.controller.signal,
        output,
      );
    }
  }

  stop() {
    const at = this.context.currentTime;
    const hadAudio = this.voiced && this.sources.size > 0;
    this.controller.abort();
    for (const source of this.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    return hadAudio ? at : null;
  }
}
