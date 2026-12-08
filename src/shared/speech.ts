export const speechProviders = ['groq', 'openai'] as const;

export type SpeechProvider = (typeof speechProviders)[number];

export type VoiceSettings = {
  sttProvider: SpeechProvider;
  ttsProvider: SpeechProvider;
};

/** Bounds for a single recording or synthesized audio segment. */
export const maxRecordingSeconds = 120;
export const maxRecordingBytes = 10 * 1024 * 1024;
export const maxPlaybackCharacters = 4096;
export const maxGroqPlaybackCharacters = 200;
