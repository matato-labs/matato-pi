import type { SessionsService } from './service.ts';

const source = (id: string, utterance: string) => `web:voice:${id}:${utterance}`;

export class VoicePromptConflict extends Error {}

/** A spoken prompt uses the normal web queue but never releases an uncertain turn. */
export function submitVoicePrompt(
  service: SessionsService,
  id: string,
  utterance: string,
  message: string,
) {
  const key = source(id, utterance);
  const existing = service.repo.bySource(key);
  if (existing) {
    if (existing.input.message !== message)
      throw new VoicePromptConflict('That voice message ID is already in use.');
    return existing;
  }

  if (service.repo.uncertainAdmission(id))
    throw new VoicePromptConflict(
      'The previous turn has an uncertain outcome. Review the conversation before continuing with text.',
    );

  if (
    service.repo
      .pendingTurns(id)
      .some((turn) => turn.status === 'queued' && turn.source_key.startsWith(`web:voice:${id}:`))
  )
    throw new VoicePromptConflict(
      'A voice message is already queued. Wait for the bot to take it.',
    );

  return service.submitTurn(id, key, 'web', { message });
}

export function findVoicePrompt(service: SessionsService, id: string, utterance: string) {
  return service.repo.bySource(source(id, utterance));
}
