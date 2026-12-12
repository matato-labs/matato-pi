/** Bounds for a single recording or synthesized audio segment. */
export const maxRecordingSeconds = 120;
export const maxRecordingBytes = 10 * 1024 * 1024;

// A UTF-8 byte budget conservatively bounds input to the speech model's 2,000 tokens.
export const maxPlaybackBytes = 2000;

export const speechPcmRate = 24_000;
export const speechPcmType = 'application/octet-stream';
export const maxSpeechPcmBytes = speechPcmRate * 2 * 120;
export const maxVoicePromptCharacters = 12_000;

export type VoiceReceipt = {
  turn_id: string;
  status:
    | 'queued'
    | 'dispatching'
    | 'running'
    | 'waiting'
    | 'uncertain'
    | 'completed'
    | 'failed'
    | 'cancelled';
  reply?: string;
};
