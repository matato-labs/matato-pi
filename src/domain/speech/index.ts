export type SpeechFormat = 'wav' | 'pcm';

export interface SpeechGateway {
  transcribe(key: string, file: File, signal: AbortSignal): Promise<string>;
  speak(
    key: string,
    text: string,
    signal: AbortSignal,
    format: SpeechFormat,
  ): Promise<ReadableStream<Uint8Array>>;
}

export class SpeechError extends Error {
  constructor(
    readonly code: 'unavailable' | 'cancelled' | 'timeout' | 'provider',
    message: string,
  ) {
    super(message);
  }
}

type SpeechOptions = {
  fetchSecret(key: string): string;
  gateway: SpeechGateway;
};

function credential(fetchSecret: SpeechOptions['fetchSecret']) {
  try {
    const key = fetchSecret('OPENAI_API_KEY');
    if (key.trim()) return key;
  } catch {
    // Never pass a credential store error to the client or diagnostics.
  }
  throw new SpeechError(
    'unavailable',
    'Set OPENAI_API_KEY in Settings → Voice and unlock the host credential store.',
  );
}

/** Read the saved OpenAI key on each request. Cancel work on disconnect, timeout, or shutdown. */
export function createSpeechService(options: SpeechOptions) {
  const shutdown = new AbortController();

  async function run<T>(
    client: AbortSignal,
    call: (key: string, signal: AbortSignal) => Promise<T>,
  ) {
    const timeout = AbortSignal.timeout(60_000);
    const signal = AbortSignal.any([client, timeout, shutdown.signal]);
    if (signal.aborted) throw new SpeechError('cancelled', 'Speech request cancelled.');
    const key = credential(options.fetchSecret);

    // A provider that misses cancellation must not hold an HTTP handler or block shutdown.
    let abort!: () => void;
    const interrupted = new Promise<never>((_resolve, reject) => {
      abort = () => reject(new Error('Speech request interrupted'));
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      return await Promise.race([call(key, signal), interrupted]);
    } catch (error) {
      if (timeout.aborted) throw new SpeechError('timeout', 'Speech request timed out.');
      if (signal.aborted) throw new SpeechError('cancelled', 'Speech request cancelled.');
      if (error instanceof SpeechError) throw error;
      throw new SpeechError(
        'provider',
        'Speech provider unavailable. Try again or check Settings → Voice.',
      );
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  return {
    transcribe(file: File, signal: AbortSignal) {
      return run(signal, (key, active) => options.gateway.transcribe(key, file, active));
    },
    speak(text: string, signal: AbortSignal, format: SpeechFormat = 'wav') {
      return run(signal, (key, active) => options.gateway.speak(key, text, active, format));
    },
    close() {
      shutdown.abort();
    },
  };
}

export type SpeechService = ReturnType<typeof createSpeechService>;
