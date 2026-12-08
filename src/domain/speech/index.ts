import type { SpeechProvider, VoiceSettings } from '../../shared/speech.ts';
import { SpeechProviderFailure } from './providerFailure.ts';

export { SpeechProviderFailure };

export type SpeechRoute = {
  provider: SpeechProvider;
  model: string;
  key: string;
  voice?: string;
};

export interface SpeechGateway {
  transcribe(route: SpeechRoute, file: Blob, signal: AbortSignal): Promise<string>;
  speak(route: SpeechRoute, text: string, signal: AbortSignal): Promise<Response>;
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
  getVoice(): VoiceSettings;
  fetchSecret(key: string): string;
  gateway: SpeechGateway;
};

const defaults = {
  STT: { groq: { model: 'whisper-large-v3-turbo' }, openai: { model: 'whisper-1' } },
  TTS: {
    groq: { model: 'canopylabs/orpheus-v1-english', voice: 'troy' },
    openai: { model: 'tts-1', voice: 'alloy' },
  },
} as const;

function credential(provider: SpeechRoute['provider'], fetchSecret: SpeechOptions['fetchSecret']) {
  const name = provider === 'groq' ? 'GROQ_API_KEY' : 'OPENAI_API_KEY';
  try {
    const key = fetchSecret(name);
    if (key.trim()) return key;
  } catch {
    // Never pass a credential store error to the client or diagnostics.
  }
  throw new SpeechError(
    'unavailable',
    `Set ${name} in Settings → Voice and unlock the host credential store.`,
  );
}

function route(
  { getVoice, fetchSecret }: SpeechOptions,
  operation: keyof typeof defaults,
): SpeechRoute {
  const voice = getVoice();
  const provider = operation === 'STT' ? voice.sttProvider : voice.ttsProvider;

  return { provider, ...defaults[operation][provider], key: credential(provider, fetchSecret) };
}

/** Resolve the saved provider on each request, and cancel upstream work on disconnect, timeout, or shutdown. */
export function createSpeechService(options: SpeechOptions) {
  const shutdown = new AbortController();

  async function run<T>(
    operation: 'STT' | 'TTS',
    client: AbortSignal,
    call: (route: SpeechRoute, signal: AbortSignal) => Promise<T>,
  ) {
    const timeout = AbortSignal.timeout(60_000);
    const signal = AbortSignal.any([client, timeout, shutdown.signal]);
    if (signal.aborted) throw new SpeechError('cancelled', 'Speech request cancelled.');
    const target = route(options, operation);

    // A provider that misses cancellation must not hold an HTTP handler or block shutdown.
    let abort!: () => void;
    const interrupted = new Promise<never>((_resolve, reject) => {
      abort = () => reject(new Error('Speech request interrupted'));
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      return await Promise.race([call(target, signal), interrupted]);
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
      return run('STT', signal, (target, active) =>
        options.gateway.transcribe(target, file, active),
      );
    },
    speak(text: string, signal: AbortSignal) {
      return run('TTS', signal, (target, active) => options.gateway.speak(target, text, active));
    },
    close() {
      if (shutdown.signal.aborted) return;
      shutdown.abort();
      options.gateway.close();
    },
  };
}

export type SpeechService = ReturnType<typeof createSpeechService>;
