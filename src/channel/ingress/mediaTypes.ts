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
  getEvent(id: number): MediaEvent | null;
  // Return preparing events and every event with a nonempty media_artifacts map.
  listMediaEvents(): Array<MediaEvent>;
  updateEvent(id: number, changes: MediaEventChanges): void;
  transaction<T>(operation: () => T): T;
}

export interface MediaAuthority {
  // In the repository transaction: enabled/connected connection, active owned binding,
  // and matching connection/binding epochs. Return null for revoked/stale authority.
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
  // Release the response/socket even when no body was consumed.
  close(): void;
}

export interface MediaTransport {
  // Trust boundary: honor abort, never redirect/retry/decompress, pin Discord requests
  // to the validated URL and Telegram to api.telegram.org/file/bot<TOKEN>/<filePath>.
  // Reject private DNS/socket addresses. Never include tokens or URLs in error logs.
  download(request: MediaDownload): Promise<MediaResponse>;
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
  admit(data: Uint8Array, register: (id: string) => void): MediaArtifact;
  read(id: string): { data: Buffer; artifact: MediaArtifact };
  localPath(id: string): string;
  delete(id: string): void;
}

export class MediaError extends Error {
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
