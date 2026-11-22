import { parentPort, workerData } from 'node:worker_threads';

import { getDocumentProxy } from 'unpdf';

import { maxAttachmentTextBytes } from '../shared/attachments.ts';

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
    let lastTextPage = 0;

    for (let page = 1; page <= pdf.numPages; page++) {
      const { items } = await (await pdf.getPage(page)).getTextContent();
      const gap = lastTextPage ? page - lastTextPage : 0;
      const text = pageText(items, remaining - gap);
      if (!text) continue;

      parts.push('\n'.repeat(gap), text);
      remaining -= Buffer.byteLength(text) + gap;
      lastTextPage = page;
    }

    return parts.join('');
  } finally {
    await pdf.loadingTask.destroy();
  }
}

type TextItems = Awaited<
  ReturnType<
    Awaited<ReturnType<Awaited<ReturnType<typeof getDocumentProxy>>['getPage']>>['getTextContent']
  >
>['items'];

function hasText(item: TextItems[number]) {
  return 'str' in item && /\S/.test(item.str);
}

function pageText(items: TextItems, remaining: number) {
  // Whitespace and separators outside these items are trimmed from the page.
  const first = items.findIndex(hasText);
  if (first < 0) return '';

  const last = items.findLastIndex(hasText);
  const parts: Array<string> = [];
  let separator = '';

  for (let i = first; i <= last; i++) {
    const item = items[i];
    if (!('str' in item)) continue;

    let text = item.str;
    if (i === first) text = text.trimStart();
    if (i === last) text = text.trimEnd();
    remaining -= Buffer.byteLength(text) + separator.length;
    if (remaining < 0) throw new Error('PDF text exceeds 16 KB.');

    parts.push(separator, text);
    separator = item.hasEOL ? '\n' : ' ';
  }

  return parts.join('');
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
