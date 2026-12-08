# Dictation and on-demand reply playback through Portkey

**Status:** Accepted. Dictation and reply playback are opt-in actions in the desktop and private web app.

## Decision

Add two independent actions to the shared Electron and private web UI. **Dictate** records until the user presses Stop. Transcribe the finished recording into the current draft. Only **Send** submits a turn. **Listen**, next to **Copy** on a completed bot reply, reads that reply on request. Do not speak session completion events, queue background replies, or read code aloud. Keep file names and paths in spoken explanations.

Pi remains the reasoning engine. Dictation and playback use cloud speech providers through the open-source [Portkey gateway](https://github.com/Portkey-AI/gateway). They do not use the Pi model credentials implicitly. Neither action needs MCP, a conversational audio model, or a new chat transport.

## Configure speech on the host

Open **Settings → Secrets** on the workspace that runs the bot. Save `GROQ_API_KEY` to enable the default dictation route, or `OPENAI_API_KEY` to enable the default playback route. Either feature works without the other. The host needs an unlocked OS credential store and network access to the selected provider. No Portkey account, model download, or separate speech service is required. These are normal workspace secrets, with the same access policy as other entries in Secrets.

To change routing, set these variables in the backend process environment and restart the backend. Set both the provider and a compatible model when switching providers. Enter the key in Secrets, **not** in a model or voice field.

| Operation | Host variable | Default |
| --- | --- | --- |
| Dictation | `MATATO_SPEECH_STT_PROVIDER` | `groq` |
| Dictation | `MATATO_SPEECH_STT_MODEL` | `whisper-large-v3-turbo` |
| Playback | `MATATO_SPEECH_TTS_PROVIDER` | `openai` |
| Playback | `MATATO_SPEECH_TTS_MODEL` | `tts-1` |
| Playback | `MATATO_SPEECH_TTS_VOICE` | `alloy` |

For example, to use OpenAI for both, set `MATATO_SPEECH_STT_PROVIDER=openai` and `MATATO_SPEECH_STT_MODEL=whisper-1`. The Pi model stays unchanged. Provider API charges and retention policies apply to each operation.

## Entry points: record first, send separately

```mermaid
sequenceDiagram
  actor User
  participant UI as Composer
  participant Speech as Matato speech API
  participant Pi as Existing Pi session
  User->>UI: Dictate, speak, Stop
  UI->>Speech: Upload finished recording
  Speech-->>UI: Transcript
  UI-->>User: Editable text in original draft
  User->>UI: Edit and Send
  UI->>Pi: Existing text command
```

1. Capture audio only after an explicit microphone action. Show the recording state and a Stop control. Release the microphone on stop, cancellation, or navigation. Web capture requires a secure context such as HTTPS or localhost. In Electron, `src/desktop/workspaceMicrophone.ts` requests consent for audio capture in the active workspace document only. Keep camera, unrelated origins, and embedded frames denied.
2. Add the transcript to the originating conversation’s draft. Reuse the session-scoped draft handling in `src/ui/hooks/useConversationDraft.ts`. Never replace text typed during transcription or insert a late result into another session. Silence, permission denial, and provider failures must leave existing text intact.
3. Keep the existing Send action, turn queue, session WebSocket, and Pi transcript unchanged. This design does not show partial words during recording.

## Domain: one gateway, two configured operations

```mermaid
flowchart LR
  UI[Shared UI] --> API[Protected Matato UI routes]
  API --> S[Speech service]
  S --> G[Portkey on the Matato host]
  K[Host credential store] --> S
  G --> STT[Transcription provider]
  G --> TTS[Playback provider]
```

1. Provide two narrow backend operations, not a general proxy. The browser sends the recording as a binary `POST /api/ui/speech/transcriptions`; a valid response is `{ "text": "…" }`. For `POST /api/ui/speech/playback`, the browser sends `{ "text": "…" }` and receives audio. Between Matato and Portkey, send a bounded multipart recording to Portkey’s [`/v1/audio/transcriptions`](https://portkey.ai/docs/product/ai-gateway/multimodal-capabilities/speech-to-text). For playback, send bounded speakable text to [`/v1/audio/speech`](https://portkey.ai/docs/product/ai-gateway/multimodal-capabilities/text-to-speech). Limit request size and duration, apply timeouts, and cancel upstream requests where supported.
2. Build Portkey’s pinned upstream audio handlers into a private module (`dist/speech/portkey.mjs`). The backend loads it on the first speech request. The public Portkey console, HTTP listener, and request logger do not run. Keep it private; do not expose an unauthenticated gateway or accept arbitrary upstream URLs, headers, or credentials from the browser. Do not enable speech if gateway startup or isolation fails. Text chat must still work.
3. Configure the provider and model separately for each operation, plus a supported playback voice. For example, Groq can transcribe while OpenAI generates speech, even if Pi uses Claude. Use the host’s existing OS credential store for keys. Provider availability, model names, voice IDs, and accepted recording formats depend on the route; verify the first supported combinations in the packaged app. A provider with chat support does not necessarily support speech.

## Outputs: one selected reply, one player

```mermaid
sequenceDiagram
  actor User
  participant UI as Completed reply
  participant Player as Shared playback controller
  participant Speech as Matato speech API
  User->>UI: Listen beside Copy
  UI->>Player: Selected reply text
  Player->>Player: Stop prior playback; extract prose and paths
  Player->>Speech: Request audio for speakable text only
  Speech-->>Player: Audio
  Player-->>User: Play until done or stopped
```

1. Parse reply Markdown rather than reading the transcript DOM. Keep visible prose, link labels, and inline file names. Skip fenced or indented code, commands, and tool traces. For example, “Edit `src/ui/App.tsx`, then run `npm test`” should retain the path but not read the command. Do not offer playback for a code-only reply. Copy must still return the original text.
2. One playback controller owns the active request and player. Listen becomes Stop. Selecting a different reply stops the first, and late responses cannot restart it. Never request speech from a completion notification, session snapshot, or history replay. Use the shared `Action` control with an accessible name and a mobile touch target of at least 44 × 44 px.
3. Do not persist recordings or generated audio in Matato. Do not log audio, reply contents, or credentials at the gateway. Explain that the selected provider receives audio for dictation or the filtered reply text for playback. Provider retention is separate from Matato retention.

## Implementation map

```text
package.json, package-lock.json       MODIFIED: pin the gateway dependency
scripts/prepareSpeechGateway.mjs      ADDED: bundle the two upstream audio handlers
src/desktop/workspaceMicrophone.ts    ADDED: narrowly scoped microphone consent
src/ui/components/composer.tsx        MODIFIED: Dictate / Stop
src/ui/components/transcript.tsx      MODIFIED: Listen / Stop beside Copy
src/ui/hooks/useDictation.ts          ADDED: capture, cancel, and transcribe a recording
src/ui/hooks/useConversationDraft.ts  MODIFIED: append to the current draft
src/ui/hooks/useSpeechPlayback.ts     ADDED: own playback and cancellation
src/shared/speakableText.ts           ADDED: extract prose and file paths
src/server/api/{index,speech}.ts      MODIFIED / ADDED: register speech operations
src/domain/speech/                   ADDED: operation settings, limits, gateway contract
src/server/speechGateway.ts           ADDED: manage Portkey and call its audio endpoints
src/storage/nativeSecrets.ts          REUSE: store provider credentials on the host
src/domain/sessions/presentation.ts   MODIFIED: distinguish interrupted/tool replies from final ones
```

The routing configuration is host-level. No database migration or audio storage is needed.

## Before and after

```mermaid
flowchart LR
  Type[Type] --> Draft[Editable draft]
  Mic[New: Dictate and Stop] --> STT[Transcription] --> Draft
  Draft --> Send --> Pi --> Reply[Visible reply]
  Reply --> Copy
  Reply --> Listen[New: explicit Listen] --> Audio[Selected reply only]
```

## Acceptance checks

- Record, stop, and edit a draft without creating a turn. Send it once and confirm it reaches the selected bot. Repeat while switching sessions and while editing an existing draft.
- Finish two sessions at the same time. Neither speaks or calls the speech provider. Play one reply, select the other, then stop. Confirm that at most one reply is audible and that an old request cannot resume.
- Exercise prose, inline paths, commands, code blocks, and code-only replies. Confirm Listen filters text without changing Copy or stored history.
- Test microphone permission, credential failure, provider timeout, and missing gateway in both the packaged desktop app and the private web app. Confirm that typing, sending, and reading replies still work. Verify packaged gateway startup without a global Node CLI or manual install before enabling the feature by default.
