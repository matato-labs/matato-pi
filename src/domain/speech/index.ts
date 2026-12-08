export type SpeechRoute = {
  provider: 'groq' | 'openai';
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
  env: Readonly<Record<string, string | undefined>>;
  fetchSecret(key: string): string;
  gateway: SpeechGateway;
};

const defaults = {
  STT: { provider: 'groq', model: 'whisper-large-v3-turbo' },
  TTS: { provider: 'openai', model: 'tts-1' },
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
    `Set ${name} in Secrets and unlock the host credential store.`,
  );
}

function route({ env, fetchSecret }: SpeechOptions, operation: keyof typeof defaults): SpeechRoute {
  const prefix = `MATATO_SPEECH_${operation}_`;
  const provider = env[`${prefix}PROVIDER`] ?? defaults[operation].provider;
  if (provider !== 'groq' && provider !== 'openai')
    throw new SpeechError('unavailable', 'Check the speech provider on the host.');

  const model = env[`${prefix}MODEL`] ?? defaults[operation].model;
  const voice = operation === 'TTS' ? (env.MATATO_SPEECH_TTS_VOICE ?? 'alloy') : undefined;
  const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/;
  if (!identifier.test(model) || (voice !== undefined && !identifier.test(voice)))
    throw new SpeechError('unavailable', 'Check the speech model and voice on the host.');

  return { provider, model, voice, key: credential(provider, fetchSecret) };
}

/** Resolve only host-selected routes, and cancel upstream work on disconnect, timeout, or shutdown. */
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
    } catch {
      if (timeout.aborted) throw new SpeechError('timeout', 'Speech request timed out.');
      if (signal.aborted) throw new SpeechError('cancelled', 'Speech request cancelled.');
      throw new SpeechError(
        'provider',
        'Speech provider unavailable. Check the host configuration.',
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
