import { Worker } from 'node:worker_threads';

import {
  attachmentError,
  attachmentImageType,
  attachmentTextBytes,
  documentPrompt,
  maxAttachmentTextBytes,
  maxTotalAttachmentBytes,
  type AttachmentUpload,
} from '../shared/attachments.ts';
import { sessionDisplayTextBytes } from '../shared/sessionProtocol.ts';

let activePdfWorkers = 0;

class AttachmentError extends Error {}

async function pdfText(data: Uint8Array): Promise<string> {
  if (activePdfWorkers >= 2) throw new AttachmentError('PDF extraction is busy. Try again.');

  const worker = new Worker(
    new URL(
      import.meta.url.endsWith('.ts') ? './pdfTextWorker.ts' : '../server/pdfTextWorker.js',
      import.meta.url,
    ),
    { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 96 } },
  );
  activePdfWorkers++;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    return await new Promise<string>((resolve, reject) => {
      timeout = setTimeout(() => reject(new AttachmentError('PDF extraction timed out.')), 5000);
      worker.once('message', (result: { text: string } | { error: string }) => {
        if ('text' in result) resolve(result.text);
        else reject(new AttachmentError(result.error));
      });
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('PDF worker exited')));
    });
  } finally {
    clearTimeout(timeout);
    await worker.terminate();
    activePdfWorkers--;
  }
}

function hasImageHeader(
  bytes: Buffer,
  mimeType: NonNullable<ReturnType<typeof attachmentImageType>>,
) {
  switch (mimeType) {
    case 'image/jpeg':
      return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    case 'image/png':
      return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    case 'image/gif':
      return ['GIF87a', 'GIF89a'].includes(bytes.toString('latin1', 0, 6));
    case 'image/webp':
      return (
        bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'
      );
  }
}

async function readAttachment({ name, data }: AttachmentUpload) {
  const bytes = Buffer.from(data, 'base64');
  const invalid = attachmentError(name, bytes.length);

  if (invalid) throw new AttachmentError(invalid);
  if (bytes.toString('base64') !== data) throw new AttachmentError('Invalid file encoding.');

  const mimeType = attachmentImageType(name);
  if (mimeType) {
    if (!hasImageHeader(bytes, mimeType))
      throw new AttachmentError('The file does not match its extension.');
    return { image: { data, mimeType } } as const;
  }

  const isPdf = name.toLowerCase().endsWith('.pdf');
  const hasPdfHeader = bytes.subarray(0, 5).equals(Buffer.from('%PDF-'));

  if (isPdf !== hasPdfHeader) throw new AttachmentError('The file does not match its extension.');

  const text = isPdf ? await pdfText(bytes) : decodeText(bytes);
  return { name, text: checkedText(text, isPdf) } as const;
}

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  } catch {
    throw new AttachmentError('Use a nonempty UTF-8 text file.');
  }
}

function checkedText(text: string, isPdf: boolean): string {
  // Reject binary control bytes in files presented as text.
  // oxlint-disable-next-line no-control-regex
  if (!text || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(text))
    throw new AttachmentError(
      isPdf
        ? 'The PDF has no readable text. Scanned PDFs are not supported.'
        : 'Use a nonempty UTF-8 text file.',
    );
  if (attachmentTextBytes(text) > maxAttachmentTextBytes)
    throw new AttachmentError('File text exceeds 16 KB. Attach a shorter excerpt.');

  return text;
}

function uploadBytes(data: string): number {
  // Canonical base64 adds at most two padding bytes per file.
  return (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
}

async function readAttachments(uploads: Array<AttachmentUpload>) {
  const documents = [];
  const images = [];
  for (const upload of uploads) {
    try {
      const file = await readAttachment(upload);
      if (file.image) {
        images.push(file.image);
        continue;
      }
      documents.push(file);
    } catch (error) {
      const reason =
        error instanceof AttachmentError
          ? error.message
          : 'Cannot read the file. Check its format.';
      return { error: `${upload.name}: ${reason}` } as const;
    }
  }

  return { documents, images } as const;
}

/** Validate uploaded bytes and build a turn with images and bounded document text. */
export async function attachedTurn(message: string, uploads: Array<AttachmentUpload>) {
  if (uploads.reduce((sum, { data }) => sum + uploadBytes(data), 0) > maxTotalAttachmentBytes)
    return { error: 'Attachments exceed 8 MiB together.' } as const;

  const files = await readAttachments(uploads);
  if (files.error !== undefined) return { error: files.error } as const;

  const { documents, images } = files;
  const prompt = documentPrompt(
    message.trim(),
    documents,
    uploads.map(({ name }) => name),
  );

  // Keep queued edits and rejected-turn recovery within the existing display limit.
  if (attachmentTextBytes(prompt) > sessionDisplayTextBytes - 1000)
    return {
      error:
        'Message and attachment text exceed 23 KB together. Shorten the message or remove a file.',
    } as const;

  return { input: { message: prompt, ...(images.length && { images }) } } as const;
}
