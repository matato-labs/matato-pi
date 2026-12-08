# Dictation and on-demand reply playback through Portkey

**Status:** Accepted for the desktop and private web app.

## Decision

Speech is an input and output option, not a second reasoning engine. **Dictate** records until Stop (up to two minutes) and appends the transcript to the current editable draft. Only **Send** submits a turn to Pi. Cancellation, navigation, and failed transcription must neither change another draft nor discard edits made during transcription.

**Listen**, beside **Copy**, plays one completed reply on request. It reads prose, link labels, and inline file paths, but skips commands, code, and tool traces. Code-only replies have no Listen action. Copy still returns the original Markdown. One player requests audio one segment at a time; stopping, switching replies, or leaving the conversation cancels it. New replies never play automatically.

## Configuration and privacy

Open **Settings → Voice** and save an OpenAI API key. Both actions read `OPENAI_API_KEY` from the workspace Secrets service on each request. An existing key works without re-entry. Replacing it needs no restart. The browser sees whether the key exists, never its stored value. Speech does not read environment credentials or change the Pi model.

The host needs network access to OpenAI and an unlocked OS credential store. OpenAI receives the finished recording for dictation or the filtered reply text for playback; its charges and retention policies apply. Matato does not store recordings or generated audio. In the browser, microphone capture requires HTTPS or localhost. In Electron, only the active workspace’s main document can request audio capture, with explicit consent. Camera access is not granted.

## Gateway boundary

Matato bundles the pinned [Portkey](https://github.com/Portkey-AI/gateway) audio handlers inside the host; no Portkey account, service, public listener, or separate installation is needed. The protected UI routes expose only two operations:

| Route | Request | Response | OpenAI model |
| --- | --- | --- | --- |
| `POST /api/ui/speech/transcriptions` | Finished recording (binary) | `{ "text": "…" }` | `whisper-1` |
| `POST /api/ui/speech/playback` | `{ "text": "…" }` | WAV audio | `tts-1`, `alloy` voice |

The host constructs the upstream request; the client cannot supply provider URLs, credentials, or headers. Bound request and response sizes, concurrency, and duration. Cancel upstream work on disconnect or shutdown. Do not log audio, reply text, credentials, or raw provider errors. A failure shows a five-second chat alert and leaves text chat available.
