import type {
  ImageInput,
  Model,
  SessionsRepository,
  Turn,
  TurnInput,
  TurnPatch,
  TurnStatus,
} from './types.ts';

export const admittedStatuses: Array<TurnStatus> = [
  'dispatching',
  'running',
  'waiting',
  'uncertain',
];

export const unfinishedStatuses: Array<TurnStatus> = ['queued', ...admittedStatuses];

export const waitingStatuses: Array<TurnStatus> = ['queued', 'dispatching', 'running', 'waiting'];

/** Reject images only when the selected model declares incompatible input. */
export function imageModelError(input: TurnInput, model: Model | null): string | undefined {
  if (input.images?.length && model?.input && !model.input.includes('image'))
    return 'The selected model does not support images. Choose an image-capable model.';
}

/** Cancel only an owned queued web turn, atomically against dispatch admission. */
export function cancelQueuedWebTurn(
  repository: SessionsRepository,
  sessionId: string,
  turnId: string,
): Turn {
  return repository.transaction(() => {
    const turn = repository.getTurn(turnId);

    if (!turn || turn.session_id !== sessionId || turn.source_kind !== 'web')
      throw new Error('Turn not found');

    if (turn.status !== 'queued') throw new Error('Turn is no longer queued');

    return repository.changeTurn(turnId, { status: 'cancelled', error: 'Cancelled' }, ['queued'])!;
  });
}

/**
 * Validate prompt content, source identity, and bounded base64 image payloads.
 * @param input - The proposed message and optional images.
 * @param sourceKey - The durable source deduplication key.
 * @param sourceKind - The source category.
 * @throws An error for empty sources, unsupported fields, empty or oversized input, or invalid images.
 */
export function validateTurn(input: TurnInput, sourceKey: string, sourceKind: string): void {
  if (!sourceKey || !sourceKind) throw new Error('Empty turn source');

  if (new TextEncoder().encode(input.message).length > 100_000)
    throw new Error('Prompt exceeds 100 KB');

  if (Object.keys(input).some((key) => !['message', 'images', 'channelContext'].includes(key)))
    throw new Error('Unsupported turn input');

  if (input.channelContext !== undefined) validateChannelContext(input.channelContext, sourceKind);

  const images = input.images ?? [];

  if (!input.message.trim() && images.length === 0) throw new Error('Empty turn input');

  validateImages(images);
}

function validateChannelContext(
  context: NonNullable<TurnInput['channelContext']>,
  source: string,
): void {
  if (!context || typeof context !== 'object') throw new Error('Invalid channel context');

  const fields = [
    'platform',
    'actorId',
    'actorType',
    'audience',
    'channelId',
    'guildId',
    'threadId',
  ];

  if (
    source !== 'channel' ||
    Object.keys(context).some((key) => !fields.includes(key)) ||
    !validChannelIdentity(context)
  )
    throw new Error('Invalid channel context');
}

function validChannelIdentity(context: NonNullable<TurnInput['channelContext']>): boolean {
  const ids = [context.actorId, context.channelId];
  const optionalIds = [context.guildId, context.threadId];
  const validId = (id: string) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(id);

  return (
    ['discord', 'telegram'].includes(context.platform) &&
    ['user', 'bot', 'chat', 'unknown'].includes(context.actorType) &&
    ['private', 'shared', 'unknown'].includes(context.audience) &&
    ids.every(validId) &&
    optionalIds.every((id) => id === undefined || validId(id))
  );
}

function validateImages(images: Array<ImageInput>): void {
  if (images.length > 4) throw new Error('Expected at most four images');

  if (images.reduce((sum, image) => sum + image.data.length, 0) > 14_000_000)
    throw new Error('Invalid images or encoded image payload exceeds 14 MB');

  for (const image of images) validateImage(image);
}

function validateImage(image: ImageInput): void {
  const supported = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(image.mimeType);
  const fields = Object.keys(image).every((key) => ['type', 'data', 'mimeType'].includes(key));
  const type = image.type === undefined || image.type === 'image';

  if (!supported || !fields || !type || !validBase64(image.data))
    throw new Error('Invalid images or encoded image payload exceeds 14 MB');
}

function validBase64(data: string): boolean {
  return data.length > 0 && data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data);
}

/**
 * Determine a terminal turn patch from its assistant result and stop reason.
 * @param turn - The turn to settle.
 * @returns A completed or failed status patch with an appropriate error.
 */
export function turnOutcome(turn: Turn): TurnPatch {
  if (!turn.result) return { status: 'failed', error: 'Turn ended without assistant output' };

  const reason = turn.result.stopReason ?? 'stop';

  if (['error', 'aborted', 'length', 'deferred'].includes(reason))
    return { status: 'failed', error: turn.result.errorMessage ?? reason };

  return { status: 'completed', error: null };
}
