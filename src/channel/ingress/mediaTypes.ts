export interface MediaAttachment {
  provider?: string | null;
  id?: string | null;
  url?: string | null;
  file_id?: string | null;
  kind?: string | null;
  channel_id?: string | null;
  message_id?: string | null;
  filename?: string | null;
  content_type?: string | null;
  size?: number | null;
}

// These keys are persisted provider JSON, not application naming conventions.
export interface MediaPayload {
  channel_key: string;
  source_channel_key?: string | null;
  external_message_key: string;
  text?: string | null;
  metadata?: { attachments?: Array<MediaAttachment> } | null;
}

export interface MediaInput {
  message: string;
  images?: Array<{
    type: 'image';
    data: string;
    mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  }>;
}

export interface MediaArtifact {
  id: string;
  size: number;
  content_type: string;
  filename: string;
}

export interface MediaEvent {
  id: number;
  connectionId: number;
  bindingId: number | null;
  connectionEpoch: number;
  bindingEpoch: number | null;
  state: string;
  payload: MediaPayload;
  preparedInput: MediaInput | null;
  mediaArtifacts: Record<string, boolean>;
  error: string | null;
}

export interface MediaConnection {
  id: number;
  provider: 'discord' | 'telegram';
  epoch: number;
}

export type MediaEventChanges = Partial<
  Pick<MediaEvent, 'state' | 'preparedInput' | 'mediaArtifacts' | 'error'>
>;

export interface MediaRepository {
  /**
   * Loads persisted attachment preparation state.
   * @param id - Channel event ID.
   * @returns Media event, or null if missing.
   */
  getEvent(id: number): MediaEvent | null;

  /**
   * Lists preparing events and all events with artifact ownership markers.
   * @returns Events requiring recovery or ownership cleanup.
   */
  listMediaEvents(): Array<MediaEvent>;

  /**
   * Persists preparation state and artifact ownership.
   * @param id - Channel event ID.
   * @param changes - Fields to replace.
   * @throws {Error} If persistence fails.
   */
  updateEvent(id: number, changes: MediaEventChanges): void;

  /**
   * Runs synchronous preparation changes atomically.
   * @param operation - Work to commit or roll back together.
   * @returns Operation result.
   * @throws {Error} If the operation or transaction fails.
   */
  transaction<T>(operation: () => T): T;
}

export interface MediaAuthority {
  /**
   * Checks enabled connection, active owned binding and both pinned generations in a transaction.
   * @param event - Persisted event whose media is being prepared.
   * @returns Current owning connection, or null for revoked or stale authority.
   */
  authorize(event: MediaEvent): MediaConnection | null;
}

export type MediaDownload = (
  | { provider: 'discord'; connectionId: number; url: string }
  | { provider: 'telegram'; connectionId: number; filePath: string }
) & {
  connectionEpoch: number;
  signal: AbortSignal;
  redirect: 'error';
  retry: false;
  decompress: false;
};

export interface MediaResponse {
  status: number;
  body: AsyncIterable<Uint8Array>;
  contentLength?: number;
  contentEncoding?: string;

  /**
   * Releases the response and socket even when no body was consumed.
   */
  close(): void;
}

export interface MediaTransport {
  /**
   * Downloads only a validated provider URL with public pinned DNS and socket addresses.
   * Honors abort and refuses redirects, retries and decompression.
   * @param request - Provider route, pinned connection generation and cancellation signal.
   * @returns Streaming response that the caller must close.
   * @throws {MediaError} If authority, URL, address or transport validation fails; never log tokens or URLs.
   */
  download(request: MediaDownload): Promise<MediaResponse>;

  /**
   * Resolves Telegram file metadata using epoch-pinned credentials.
   * @param connectionId - Owning connection ID.
   * @param fileId - Provider file identity.
   * @param signal - Lookup cancellation signal.
   * @param connectionEpoch - Required connection generation.
   * @returns Provider file identity and optional path and size for further validation.
   * @throws {MediaError} If authorization, transport or bounded response validation fails.
   */
  getTelegramFile(
    connectionId: number,
    fileId: string,
    signal: AbortSignal,
    connectionEpoch: number,
  ): Promise<{
    file_id: string;
    file_path?: string;
    file_size?: number;
  }>;
}

export interface MediaFiles {
  /**
   * Writes a private exclusive file after quota checks and durable registration.
   * @param data - Nonempty bytes within the media size limit.
   * @param register - Persists the candidate ID before file creation.
   * @returns Sniffed artifact descriptor with opaque storage identity.
   * @throws {Error} If registration, path safety, quota validation or writing fails.
   */
  admit(data: Uint8Array, register: (id: string) => void): MediaArtifact;

  /**
   * Reads a bounded regular file without following symlinks or accepting hardlinks.
   * @param id - Opaque artifact identity.
   * @returns File bytes and descriptor derived from those bytes.
   * @throws {Error} If identity, ownership, file safety or reading fails.
   */
  read(id: string): { data: Buffer; artifact: MediaArtifact };

  /**
   * Validates a stored artifact before exposing its private absolute path.
   * @param id - Opaque artifact identity.
   * @returns Validated local path.
   * @throws {Error} If the artifact cannot be safely read.
   */
  localPath(id: string): string;

  /**
   * Removes an opaque artifact without traversing a symlink; missing files are allowed.
   * @param id - Opaque artifact identity.
   * @throws {Error} If identity, root safety or unlinking fails.
   */
  delete(id: string): void;
}

export class MediaError extends Error {
  /**
   * Creates a sanitized attachment-processing error.
   * @param code - Stable diagnostic code without provider credentials.
   */
  constructor(readonly code: string) {
    super(code);
    this.name = 'MediaError';
  }
}

export const mediaLimits = {
  attachments: 4,
  bytes: 10_000_000,
  inlineBytes: 5_000_000,
  storeBytes: 100_000_000,
  storeCount: 1000,
  workers: 2,
  downloadMilliseconds: 15_000,
  preparationMilliseconds: 45_000,
} as const;
