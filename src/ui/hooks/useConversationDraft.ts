import { useEffect, useRef, useState } from 'react';

import { displayDocumentPrompt } from '../../shared/attachments.ts';
import { type SessionView } from '../apiTypes.ts';
import { restoreQueue } from '../components/composer.tsx';

import { useDraftPersistence } from './useDraftPersistence.ts';

const draftDeletedEvent = 'pi-conversation-draft-deleted';
const draftCompletionEvent = 'pi-conversation-draft-completed';
// Invalidate old callbacks even when deletion happens after their editor unmounts.
const deletions = new Map<string, number>();
// The server can keep returning a rejected attachment hint after its draft is cleared.
const consumedAttachmentHints = new Map<string, Set<string>>();

interface DraftCompletion {
  id: string;
  update: (latest: string) => string;
}

/** Cancel pending persistence before removing a successfully deleted conversation's draft. */
export function clearConversationDraft(id: string) {
  deletions.set(id, (deletions.get(id) ?? 0) + 1);
  consumedAttachmentHints.delete(id);
  window.dispatchEvent(new CustomEvent(draftDeletedEvent, { detail: id }));
  saveDraft(id, '');
}

function savedDraft(id: string): string {
  try {
    return localStorage.getItem(`pi-draft:${id}`) || '';
  } catch {
    return '';
  }
}

function saveDraft(id: string, value: string): boolean {
  try {
    if (value) localStorage.setItem(`pi-draft:${id}`, value);
    else localStorage.removeItem(`pi-draft:${id}`);
    return true;
  } catch {
    return false;
  }
}

function editorHintKind(text: string, expectedAttachment: string | null, hasImages = false) {
  const summary = displayDocumentPrompt(text);

  if (summary === expectedAttachment) return 'local-attachment';
  return summary === text && !hasImages ? 'text' : 'attachment';
}

function completeDraft(
  id: string,
  deletion: number | undefined,
  update: DraftCompletion['update'],
) {
  if (deletions.get(id) !== deletion) return;
  const event = new CustomEvent<DraftCompletion>(draftCompletionEvent, {
    detail: { id, update },
    cancelable: true,
  });
  // A remounted editor owns the latest edit, which may not be persisted yet.
  if (window.dispatchEvent(event)) saveDraft(id, update(savedDraft(id)));
}

/** Keep completion callbacks targeted to their original conversation across remounts. */
export function useConversationDraft(id: string, view?: SessionView) {
  const [draft, updateDraft] = useState(() => savedDraft(id));
  const current = useRef(draft);
  const deletion = useRef(deletions.get(id));
  const hint = useRef<string | null>(null);
  const attachmentHint = useRef<string | null>(null);
  const mounted = useRef(true);
  const { schedule, flush } = useDraftPersistence(id);

  const setDraft = (value: string) => {
    if (!mounted.current) return;
    current.current = value;
    updateDraft(value);
    schedule(() => saveDraft(id, value));
  };

  useEffect(() => {
    mounted.current = true;
    const deleted = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail !== id) return;
      schedule(null);
      current.current = '';
      updateDraft('');
    };
    const completed = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const completion = event as CustomEvent<DraftCompletion>;
      if (completion.detail.id !== id) return;
      completion.preventDefault();
      setDraft(completion.detail.update(current.current));
      flush();
    };
    window.addEventListener(draftDeletedEvent, deleted);
    window.addEventListener(draftCompletionEvent, completed);
    return () => {
      mounted.current = false;
      window.removeEventListener(draftDeletedEvent, deleted);
      window.removeEventListener(draftCompletionEvent, completed);
    };
  }, [id]);

  useEffect(() => {
    if (!view?.editor_text || view.editor_text.id === hint.current) return;

    hint.current = view.editor_text.id;
    const text = view.editor_text.text;
    const kind = editorHintKind(text, attachmentHint.current, view.editor_text.hasImages);
    if (kind === 'text') {
      setDraft(text);
      return;
    }

    const consumed = consumedAttachmentHints.get(id) ?? new Set<string>();
    if (consumed.has(hint.current)) return;
    consumed.add(hint.current);
    consumedAttachmentHints.set(id, consumed);

    // A local rejection already restores the original draft and keeps the files.
    if (kind === 'local-attachment') {
      attachmentHint.current = null;
      return;
    }

    // After queue admission or a conversation switch, restore the server's attachment text.
    const latest = current.current;
    if (latest !== text && !latest.startsWith(`${text}\n\n`)) {
      setDraft([text, latest].filter(Boolean).join('\n\n'));
    }
  }, [view?.editor_text]);

  return {
    draft,
    current,
    setDraft,
    appendTranscript: (text: string) => {
      const latest = current.current;
      setDraft(latest + (latest && !/\s$/u.test(latest) ? ' ' : '') + text);
    },
    expectAttachmentHint: (summary: string | null) => {
      attachmentHint.current = summary;
    },
    clear: (sent: string) =>
      completeDraft(id, deletion.current, (latest) => (latest === sent ? '' : latest)),
    recover: (sent: string) => completeDraft(id, deletion.current, (latest) => latest || sent),
    restore: (aborted: SessionView) =>
      completeDraft(id, deletion.current, (latest) => restoreQueue(aborted, latest)),
  };
}
