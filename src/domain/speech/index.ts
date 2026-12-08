import { SpeechProviderFailure } from './providerFailure.ts';

export { SpeechProviderFailure };

export interface SpeechGateway {
  transcribe(key: string, file: Blob, signal: AbortSignal): Promise<string>;
  speak(key: string, text: string, signal: AbortSignal): Promise<Response>;
  close(): void;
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
      throw new SpeechError(
        'provider',
        error instanceof SpeechProviderFailure
          ? error.message
          : 'Speech provider unavailable. Try again or check Settings → Voice.',
      );
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  return {
    transcribe(file: Blob, signal: AbortSignal) {
      return run(signal, (key, active) => options.gateway.transcribe(key, file, active));
    },
    speak(text: string, signal: AbortSignal) {
      return run(signal, (key, active) => options.gateway.speak(key, text, active));
    },
    close() {
      if (shutdown.signal.aborted) return;
      shutdown.abort();
      options.gateway.close();
    },
  };
}

export type SpeechService = ReturnType<typeof createSpeechService>;
