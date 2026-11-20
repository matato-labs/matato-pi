import { parentPort, workerData } from 'node:worker_threads';

import { getDocumentProxy } from 'unpdf';

import { attachmentTextBytes, maxAttachmentTextBytes } from '../shared/attachments.ts';

async function extract(data: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(data, {
    useWasm: false,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: true,
  });

  try {
    if (pdf.numPages > 100) throw new Error('PDF exceeds 100 pages.');

    const parts: Array<string> = [];
    let remaining = maxAttachmentTextBytes;

    for (let page = 1; page <= pdf.numPages; page++) {
      const { items } = await (await pdf.getPage(page)).getTextContent();
      const text = pageText(items, remaining);
      parts.push(text);
      remaining -= attachmentTextBytes(text) + 1;
    }

    return parts.join('\n').trim();
  } finally {
    await pdf.loadingTask.destroy();
  }
}

type TextItems = Awaited<
  ReturnType<
    Awaited<ReturnType<Awaited<ReturnType<typeof getDocumentProxy>>['getPage']>>['getTextContent']
  >
>['items'];

function pageText(items: TextItems, remaining: number) {
  const parts: Array<string> = [];
  for (const item of items) {
    if (!('str' in item)) continue;

    remaining -= attachmentTextBytes(item.str) + 1;
    if (remaining < 0) throw new Error('PDF text exceeds 16 KB.');

    parts.push(item.str, item.hasEOL ? '\n' : ' ');
  }

  return parts.join('').trim();
}

try {
  parentPort!.postMessage({ text: await extract(workerData as Uint8Array) });
} catch (error) {
  parentPort!.postMessage({
    error:
      error instanceof Error &&
      (error.message === 'PDF exceeds 100 pages.' || error.message === 'PDF text exceeds 16 KB.')
        ? error.message
        : 'Cannot read this PDF. Check that it is not damaged or password protected.',
  });
}
