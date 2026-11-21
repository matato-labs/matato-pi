import { Worker } from 'node:worker_threads';

import {
  attachmentError,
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

async function readAttachment({ name, data }: AttachmentUpload) {
  const bytes = Buffer.from(data, 'base64');
  const invalid = attachmentError(name, bytes.length);

  if (invalid) throw new AttachmentError(invalid);
  if (bytes.toString('base64') !== data) throw new AttachmentError('Invalid file encoding.');

  const isPdf = name.toLowerCase().endsWith('.pdf');
  const hasPdfHeader = bytes.subarray(0, 5).equals(Buffer.from('%PDF-'));

  if (isPdf !== hasPdfHeader) throw new AttachmentError('The file does not match its extension.');

  const text = isPdf ? await pdfText(bytes) : decodeText(bytes);
  return { name, text: checkedText(text, isPdf) };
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

/** Validate uploaded bytes and add bounded reference material to the durable prompt. */
export async function attachedPrompt(message: string, uploads: Array<AttachmentUpload>) {
  // Canonical base64 adds at most two padding bytes per file.
  const bytes = uploads.reduce(
    (sum, { data }) =>
      sum + (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0),
    0,
  );
  if (bytes > maxTotalAttachmentBytes)
    return { error: 'Attachments exceed 8 MiB together.' } as const;

  const documents = [];
  for (const upload of uploads) {
    try {
      documents.push(await readAttachment(upload));
    } catch (error) {
      const reason =
        error instanceof AttachmentError
          ? error.message
          : 'Cannot read the file. Check its format.';
      return { error: `${upload.name}: ${reason}` } as const;
    }
  }

  const prompt = documentPrompt(message.trim(), documents);

  // Keep queued edits and rejected-turn recovery within the existing display limit.
  if (documents.length && attachmentTextBytes(prompt) > sessionDisplayTextBytes - 1000)
    return {
      error:
        'Message and attachment text exceed 23 KB together. Shorten the message or remove a file.',
    } as const;

  return { prompt } as const;
}
