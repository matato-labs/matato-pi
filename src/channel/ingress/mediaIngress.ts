import { setImmediate as yieldMedia } from 'node:timers/promises';

import { MediaError, mediaLimits } from './mediaTypes.ts';

import type {
  MediaAttachment,
  MediaConnection,
  MediaDownload,
  MediaFiles,
  MediaInput,
  MediaPayload,
  MediaResponse,
  MediaTransport,
} from './mediaTypes.ts';

/**
 * Stops preparation after cancellation.
 * @param signal - Preparation or download cancellation signal.
 * @throws {MediaError} If cancellation has been requested.
 */
export function assertMediaActive(signal: AbortSignal): void {
  if (signal.aborted) throw new MediaError('preparation_interrupted');
}

/**
 * Races a media operation against cancellation while consuming late rejections.
 * @param promise - Pending media operation.
 * @param signal - Signal that may interrupt the wait.
 * @returns Operation result if it completes before cancellation.
 * @throws {MediaError} If cancelled.
 * @throws {Error} If the operation rejects.
 */
export function awaitMedia<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new MediaError('preparation_interrupted'));

    signal.addEventListener('abort', abort, { once: true });
    // Attach handlers even for an already aborted signal to consume late rejections.
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

function safeDiscordOrigin(url: URL, original: string): void {
  if (
    !['https://cdn.discordapp.com', 'https://media.discordapp.net'].includes(url.origin) ||
    url.username ||
    url.password ||
    url.hash ||
    /[\\\s]/.test(original)
  ) {
    throw new MediaError('untrusted_media_url');
  }
}

function discordPath(url: URL, channel: string, id: string): void {
  const parts = url.pathname.split('/');

  if (
    parts.length !== 5 ||
    parts[1] !== 'attachments' ||
    parts[2] !== channel ||
    parts[3] !== id ||
    !parts[4] ||
    /%(?:2e|2f|5c|00)/i.test(url.pathname)
  ) {
    throw new MediaError('attachment_identity_mismatch');
  }
}

function discordUrl(event: MediaPayload, item: MediaAttachment): string {
  const channel = event.source_channel_key ?? event.channel_key;

  if (
    item.provider !== 'discord' ||
    item.channel_id !== channel ||
    item.message_id !== event.external_message_key ||
    !item.id ||
    !item.url
  ) {
    throw new MediaError('attachment_identity_mismatch');
  }

  let url: URL;

  try {
    url = new URL(item.url);
  } catch {
    throw new MediaError('untrusted_media_url');
  }

  safeDiscordOrigin(url, item.url);
  discordPath(url, channel, item.id);

  return url.href;
}

function telegramIdentity(event: MediaPayload, item: MediaAttachment): string {
  const fileId = item.file_id;

  if (
    item.channel_id !== event.channel_key ||
    item.message_id !== event.external_message_key ||
    !fileId ||
    Buffer.byteLength(fileId) > 512 ||
    !['photo', 'document', 'animation', 'sticker', 'video', 'video_note'].includes(item.kind ?? '')
  ) {
    throw new MediaError('attachment_identity_mismatch');
  }

  return fileId;
}

function telegramPath(
  file: Awaited<ReturnType<MediaTransport['getTelegramFile']>>,
  fileId: string,
): string {
  const size = file.file_size ?? 0;

  if (
    file.file_id !== fileId ||
    !file.file_path ||
    !Number.isInteger(size) ||
    size < 0 ||
    size > mediaLimits.bytes
  ) {
    throw new MediaError('invalid_provider_file');
  }
  if (
    !/^(?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_.-]+$/.test(file.file_path) ||
    file.file_path.includes('..')
  ) {
    throw new MediaError('invalid_provider_path');
  }

  return file.file_path;
}

async function downloadRequest(
  options: MediaPreparation,
  item: MediaAttachment,
  signal: AbortSignal,
): Promise<MediaDownload> {
  const flags = {
    connectionEpoch: options.connection.epoch,
    signal,
    redirect: 'error',
    retry: false,
    decompress: false,
  } as const;

  if (options.connection.provider === 'discord') {
    return {
      provider: 'discord',
      connectionId: options.connection.id,
      url: discordUrl(options.event, item),
      ...flags,
    };
  }

  const fileId = telegramIdentity(options.event, item);
  const file = await awaitMedia(
    options.transport.getTelegramFile(
      options.connection.id,
      fileId,
      signal,
      options.connection.epoch,
    ),
    signal,
  );

  assertMediaActive(signal);

  return {
    provider: 'telegram',
    connectionId: options.connection.id,
    filePath: telegramPath(file, fileId),
    ...flags,
  };
}

function checkResponse(response: MediaResponse, limit: number): void {
  if (response.status === 413) throw new MediaError('media_too_large');
  if (response.status !== 200) throw new MediaError(`download_rejected:${response.status}`);
  if (response.contentEncoding && response.contentEncoding !== 'identity')
    throw new MediaError('download_encoding_rejected');

  const size = response.contentLength ?? 0;

  if (!Number.isSafeInteger(size) || size < 0 || size > limit) {
    throw new MediaError('media_too_large');
  }
}

async function collect(
  response: MediaResponse,
  limit: number,
  signal: AbortSignal,
): Promise<Buffer> {
  checkResponse(response, limit);

  const data = Buffer.allocUnsafe(limit);
  let size = 0;
  let chunks = 0;
  const iterator = response.body[Symbol.asyncIterator]();

  try {
    for (;;) {
      const chunk = await awaitMedia(iterator.next(), signal);

      assertMediaActive(signal);
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw new MediaError('media_too_large');
      data.set(chunk.value, size - chunk.value.byteLength);
      // Let deadline/abort timers run even for an immediately resolving stream.
      if (++chunks % 64 === 0) await yieldMedia();
    }
  } finally {
    if (iterator.return) void iterator.return().catch(() => {});
  }

  return data.subarray(0, size);
}

async function download(
  options: MediaPreparation,
  item: MediaAttachment,
  remaining: number,
): Promise<Buffer> {
  const controller = new AbortController();
  const abort = () => controller.abort();

  options.signal.addEventListener('abort', abort, { once: true });

  const timer = setTimeout(abort, mediaLimits.downloadMilliseconds);
  let response: MediaResponse | undefined;

  try {
    assertMediaActive(options.signal);

    const request = await downloadRequest(options, item, controller.signal);

    assertMediaActive(controller.signal);

    const pending = options.transport.download(request).then((received) => {
      if (controller.signal.aborted) {
        received.close();
        throw new MediaError('preparation_interrupted');
      }

      return received;
    });

    response = await awaitMedia(pending, controller.signal);

    return await collect(response, remaining, controller.signal);
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener('abort', abort);
    controller.abort();
    response?.close();
  }
}

export interface MediaPreparation {
  connection: MediaConnection;
  event: MediaPayload;
  transport: MediaTransport;
  files: MediaFiles;

  /**
   * Persists a false artifact marker before file creation.
   * @param id - Newly reserved opaque artifact identity.
   * @throws {Error} If ownership cannot be durably registered.
   */
  register(id: string): void;
  signal: AbortSignal;
}

function inlineMime(mime: string): mime is 'image/png' | 'image/jpeg' | 'image/webp' {
  return ['image/png', 'image/jpeg', 'image/webp'].includes(mime);
}

/**
 * Downloads bounded attachments, inlines small images and retains other private files.
 * @param options - Pinned event, transport, file owner, registration and cancellation services.
 * @returns Prepared agent input and retained artifact IDs; the owner reclaims failed candidates.
 * @throws {Error} If attachment policy, authority, download, storage or cancellation checks fail.
 */
export async function prepareMediaInput(
  options: MediaPreparation,
): Promise<{ input: MediaInput; retained: Array<string> }> {
  const attachments = options.event.metadata?.attachments ?? [];

  if (attachments.length > mediaLimits.attachments) throw new MediaError('media_policy_rejected');

  const input: MediaInput = { message: options.event.text ?? '' };
  const retained: Array<string> = [];
  let bytes = 0;

  for (const item of attachments) {
    assertMediaActive(options.signal);

    const data = await download(options, item, mediaLimits.bytes - bytes);

    assertMediaActive(options.signal);

    const artifact = options.files.admit(data, options.register);

    bytes += artifact.size;
    if (inlineMime(artifact.content_type) && artifact.size <= mediaLimits.inlineBytes) {
      input.images ??= [];
      input.images.push({
        type: 'image',
        data: data.toString('base64'),
        mimeType: artifact.content_type,
      });
      options.files.delete(artifact.id);
      continue;
    }

    const path = options.files.localPath(artifact.id);

    input.message += `\n[Private attachment path: ${JSON.stringify(path)}; ${artifact.content_type}; ${artifact.size} bytes]`;
    retained.unshift(artifact.id);
  }

  return { input, retained };
}
