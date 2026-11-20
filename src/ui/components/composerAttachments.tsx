import { useRef, useState, type DragEvent } from 'react';

import { Paperclip, X } from 'lucide-react';

import {
  attachmentError,
  attachmentExtensions,
  maxAttachments,
  maxTotalAttachmentBytes,
} from '../../shared/attachments.ts';
import { Action } from './actions.tsx';

export interface AttachmentDraft {
  files: Array<File>;
  setFiles: (files: Array<File>) => void;
}

export function useAttachmentControls(draft: AttachmentDraft, pending: boolean) {
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);

  const add = (files: FileList | Array<File>) => {
    if (pending) return;

    const next = [...draft.files];
    let bytes = next.reduce((total, file) => total + file.size, 0);
    const errors = [];

    for (const file of Array.from(files)) {
      const invalid = selectionError(file, next.length, bytes);

      if (invalid) errors.push(`${file.name}: ${invalid}`);
      else {
        next.push(file);
        bytes += file.size;
      }
    }

    setError(errors.join(' '));
    draft.setFiles(next);
  };

  const dropHandlers = {
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = pending ? 'none' : 'copy';
      setDragging(!pending);
    },
    onDragLeave(event: DragEvent) {
      if (
        !(event.relatedTarget instanceof Node) ||
        !event.currentTarget.contains(event.relatedTarget)
      )
        setDragging(false);
    },
    onDrop(event: DragEvent) {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      setDragging(false);
      add(event.dataTransfer.files);
    },
  };

  return { picker, error, setError, dragging, add, dropHandlers };
}

function selectionError(file: File, count: number, bytes: number) {
  if (count >= maxAttachments) return 'Attach up to three files.';
  if (bytes + file.size > maxTotalAttachmentBytes) return 'Attachments exceed 8 MiB together.';
  return attachmentError(file.name, file.size);
}

export function AttachmentPicker({
  controls,
  pending,
}: {
  controls: ReturnType<typeof useAttachmentControls>;
  pending: boolean;
}) {
  return (
    <>
      <input
        ref={controls.picker}
        type="file"
        hidden
        multiple
        accept={attachmentExtensions.join(',')}
        onChange={(event) => {
          if (event.currentTarget.files?.length) controls.add(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />
      <Action
        label="Attach files"
        icon={Paperclip}
        iconOnly
        className="shrink-0 [&>span]:hidden"
        disabled={pending}
        onClick={() => controls.picker.current?.click()}
      />
    </>
  );
}

export function AttachmentList({
  draft,
  controls,
  pending,
}: {
  draft: AttachmentDraft;
  controls: ReturnType<typeof useAttachmentControls>;
  pending: boolean;
}) {
  return (
    <>
      {!!draft.files.length && (
        <ul aria-label="Attached files" className="mb-2 flex flex-wrap gap-2">
          {draft.files.map((file, index) => (
            <li
              key={index}
              className="flex min-w-0 max-w-full items-center gap-1 rounded-md bg-base-200 pl-3 text-sm"
            >
              <span className="truncate" title={file.name}>
                {file.name}
              </span>
              <Action
                label={`Remove ${file.name}`}
                icon={X}
                iconOnly
                className="shrink-0 [&>span]:hidden"
                disabled={pending}
                onClick={() => {
                  controls.setError('');
                  draft.setFiles(draft.files.filter((_, position) => position !== index));
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {controls.error && (
        <p role="alert" className="mb-2 text-sm text-error [overflow-wrap:anywhere]">
          {controls.error}
        </p>
      )}
    </>
  );
}
