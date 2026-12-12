# Live voice in a conversation

Initial target: the private Matato Pi web app on Linux Chromium (including Brave), on HTTPS or a loopback origin. The Matato Pi Electron app keeps its existing dictation and Listen controls; it does not offer live voice. Other browsers and operating systems are not qualified for live voice. Keep the web app private. It does not provide user login. The reverse proxy must pass the conversation WebSocket and must not buffer `/api/ui/speech/live-playback`.

## Set up and use voice

Use a configured Pi bot. In **Settings → Voice**, save an OpenAI API key in the host credential store. The host needs access to the OpenAI Audio API. This uses the same key as dictation and Listen, and OpenAI may charge for each request. Live voice does not change the bot's model or reasoning level.

1. Open a conversation. Select **Open live voice**, read the data notice, then select **Start voice** and allow microphone access.
2. Speak after **Listening** appears. Pause after each message. Matato Pi detects the pause on your device, then transcribes the utterance and sends it through the normal conversation queue. Keep each utterance under 30 seconds. Use a headset if the microphone picks up the bot's reply.
3. Speak again or select **Stop reply audio** to interrupt playback. This also suppresses pending audio for that reply. It does not abort the bot, cancel a queued message, approve a tool, or undo an action. During an approval or other input request, use the normal controls above the composer. Speech is not an approval response.
4. **Mute voice** releases the microphone and stops audio. **Resume voice** starts capture again. **End voice** returns focus to text without closing the chat. Leaving the conversation or hiding the tab ends voice. The text editor still works during voice.

The app waits for the durable bot turn to complete before sending its final visible prose for synthesis. It does not synthesize growing model text, separate tool arguments or results, approval prompts, or thinking. The final reply can still quote information from the conversation or tools. Waiting for the final reply avoids speaking or sending incomplete Markdown or tentative tool-related output, but the full model turn, including any tool or approval wait, contributes to the latency. PCM from synthesis plays as it arrives, before the audio response ends. A long reply can contain gaps between bounded synthesis requests.

## Privacy and recovery

Matato Pi keeps only short-lived audio buffers in memory. It does not save raw microphone audio or synthesized audio. OpenAI receives a recording for each detected utterance (Whisper), including a short buffer before and after the speech, and the speakable text of the final bot reply (OpenAI TTS). Mute and End stop capture but cannot retract data already sent. It does not receive whole conversation history from the speech integration. The selected Pi model provider receives the finalized text and the usual conversation context, just as with a typed prompt. Provider retention and billing follow your provider terms. Do not speak or request sensitive data unless those terms permit it.

If the microphone is denied, use your browser permissions to allow it, then select **Resume voice**. If speech fails, check **Settings → Voice**, the host credential store, and the connection. You can always type instead.

After a disconnect, the app stops capture and playback and reconnects to the same conversation. Select **Resume voice** after the connection returns. If delivery was not confirmed, Matato Pi reads the durable receipt; it does not resend the message or replay old audio. If no receipt is available, check the chat before starting a new voice activation. A speech recording interrupted before submission is not recovered. If a bot turn has an uncertain outcome, review the chat and any external action before continuing. The voice path never retries uncertain tool actions.

## Release verification

Run on each qualified platform with a disposable conversation, a configured agent, real speech recognition and synthesis, and a real microphone. Do not use private data. Record browser and OS versions, bot model and reasoning level, host and provider regions or measured network round-trip time, audio devices, and whether echo cancellation is enabled. Reopen the conversation to verify one ordered transcript after several voice turns, interruption, mute and resume, stop, loss and restoration of the connection, permission denial, an approval, and a return to text.

Proposed release targets: for 30 short, tool-free replies, median end-of-speech to first audible output ≤2.5 s and p95 ≤5 s. For at least 20 stops per method, p95 ≤120 ms from the Stop reply audio action to silence and ≤250 ms from sustained interrupting speech onset to silence. Measure with a synchronized local input/output trace or acoustic loopback in an authorized test. Use the last speech sample, first audible reply sample, and last audible playback sample. Do not use HTTP response, audio decode, or synthesis completion as a proxy for audibility. Report tool-heavy turns separately (at least 10; include approval-to-first-audio as well as overall latency). Do not apply the tool-free target to time spent waiting for a human approval.

The browser also keeps a bounded, local performance timeline: `matato.voice.first-output`, `matato.voice.output-stop`, and `matato.voice.source-stop`. The first two use the browser output-device clock, when available. They estimate device timing, not what a person heard. The last measures when Matato Pi stops its audio sources. These measurements contain only timings and a tool-activity observation, never audio or transcript text. Synthetic browser input and stub providers can verify the application path, but cannot satisfy real-device acceptance or validate the targets.
