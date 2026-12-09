import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { attachmentPrompt } from '../prompt.ts';

import {
  attachmentError,
  attachmentImageType,
  maxTotalAttachmentBytes,
  type AttachmentUpload,
} from '../shared/attachments.ts';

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

function contentError(name: string, bytes: Buffer): string | undefined {
  const mimeType = attachmentImageType(name);
  const mismatch = 'The file does not match its extension.';

  if (mimeType) return hasImageHeader(bytes, mimeType) ? undefined : mismatch;

  const isPdf = name.toLowerCase().endsWith('.pdf');
  const hasPdfHeader = bytes.subarray(0, 5).equals(Buffer.from('%PDF-'));

  if (isPdf !== hasPdfHeader) return mismatch;
  if (isPdf) return;

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    // oxlint-disable-next-line no-control-regex
    if (text && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(text)) return;
  } catch {
    // Invalid UTF-8 is not a text attachment.
  }

  return 'Use a nonempty UTF-8 text file.';
}

function uploadBytes(data: string): number {
  return (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
}

export async function saveAttachments(
  workspace: string,
  message: string,
  uploads: Array<AttachmentUpload>,
) {
  if (uploads.reduce((sum, { data }) => sum + uploadBytes(data), 0) > maxTotalAttachmentBytes)
    return { error: 'Attachments exceed 8 MiB together.' } as const;

  const files = [];
  for (const { name, data } of uploads) {
    const bytes = Buffer.from(data, 'base64');
    const error =
      attachmentError(name, bytes.length) ??
      (bytes.toString('base64') === data ? contentError(name, bytes) : 'Invalid file encoding.');

    if (error) return { error: `${name}: ${error}` } as const;

    files.push({ name, bytes });
  }

  const root = join(await realpath(workspace), 'attachments');
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory())
    throw new Error('Invalid workspace attachments directory');

  // shortcut: Keep successful uploads with the workspace until the user deletes them; add retention if storage grows too large.
  const directory = await mkdtemp(join(root, 'turn-'));
  const discard = () => rm(directory, { recursive: true, force: true });

  try {
    const references = [];
    for (const [index, { name, bytes }] of files.entries()) {
      const path = join(directory, `${index + 1}-${name}`);
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
      references.push({ name, path });
    }

    return { message: attachmentPrompt(message, references), discard } as const;
  } catch (error) {
    await discard();
    throw error;
  }
}
