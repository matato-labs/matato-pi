/** Bounds for a single recording or synthesized audio segment. */
export const maxRecordingSeconds = 120;
export const maxRecordingBytes = 10 * 1024 * 1024;

// A UTF-8 byte budget conservatively bounds input to the speech model's 2,000 tokens.
export const maxPlaybackBytes = 2000;
