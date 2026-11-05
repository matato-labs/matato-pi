import { useRef, useState, type KeyboardEvent, type RefObject } from 'react';

import { ArrowUp, ListPlus, LoaderCircle, Square } from 'lucide-react';

import type { ExtensionDialog, DialogResponse, SessionView, SlashCommand } from '../api.js';

import { activeStatus } from './transcript.js';

/**
 * Restore steering and follow-up messages before the current draft.
 * @param view - Session view containing queued messages.
 * @param draft - Current unsent text.
 * @returns Nonempty queue entries and draft separated by blank lines.
 */
export function restoreQueue(view: SessionView, draft: string): string {
  return [...(view.queue?.steering ?? []), ...(view.queue?.followUp ?? []), draft]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Validate the UTF-8 size of a trimmed prompt before submission.
 * @param text - Proposed prompt.
 * @returns A size error above 100,000 bytes, otherwise null.
 */
export function promptError(text: string): string | null {
  return new TextEncoder().encode(text.trim()).length > 100000 ? 'Prompt exceeds 100 KB' : null;
}

/**
 * Match a leading slash query against command metadata without case sensitivity.
 * @param commands - Commands discovered for the session.
 * @param draft - Current composer text.
 * @returns Matching commands, or no commands when the draft has no slash query.
 */
export function matchingCommands(
  commands: Array<SlashCommand>,
  draft: string,
): Array<SlashCommand> {
  const query = draft.match(/^\/(\S*)/)?.[1]?.toLowerCase();

  if (query === undefined) return [];

  return commands.filter((command) =>
    `${command.name} ${command.description ?? ''} ${command.source ?? ''} ${command.sourceInfo?.scope ?? ''}`
      .toLowerCase()
      .includes(query),
  );
}

interface ComposerProps {
  view: SessionView;
  name?: string;
  draft: string;
  /**
   * Replace the editor text.
   * @param text - New draft.
   * @returns Nothing.
   */
  setDraft: (text: string) => void;
  pending: boolean;
  allowGlobalMemoryWrite?: boolean;
  setAllowGlobalMemoryWrite?: (allowed: boolean) => void;
  /**
   * Submit the current draft as a prompt or queued follow-up.
   * @returns Nothing.
   */
  send: () => void;

  /**
   * Stop Pi while preserving conversation history.
   * @returns Nothing.
   */
  stop: () => void;

  /**
   * Abort the active run and restore queued text to the draft.
   * @returns Nothing.
   */
  abort: () => void;
}

interface PickerState {
  open: boolean;
  options: Array<SlashCommand>;
  index: number;
  select: (command: string) => void;
  move: (index: number) => void;
}

function pickerKey(event: KeyboardEvent<HTMLTextAreaElement>, picker: PickerState): boolean {
  if (!picker.open || !picker.options.length) return false;

  if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();

    const step = event.key === 'ArrowDown' ? 1 : picker.options.length - 1;
    picker.move((picker.index + step) % picker.options.length);

    return true;
  }

  if (event.shiftKey || !['Enter', 'Tab'].includes(event.key)) return false;

  event.preventDefault();
  picker.select(picker.options[picker.index]!.name);

  return true;
}

function submitKey(event: KeyboardEvent<HTMLTextAreaElement>, props: ComposerProps): void {
  if (event.key !== 'Enter' || event.shiftKey) return;

  event.preventDefault();

  if (props.pending) return;

  props.send();
}

function useComposerKeyboard(props: ComposerProps, input: RefObject<HTMLTextAreaElement | null>) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const options = matchingCommands(props.view.commands ?? [], props.draft);
  const open = props.draft.startsWith('/') && dismissed !== props.draft;
  const select = (command: string) => {
    const next = props.draft.replace(/^\/\S*/, `/${command}`);
    props.setDraft(next);
    setDismissed(next);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(command.length + 1, command.length + 1);
    });
  };
  const picker: PickerState = {
    open,
    options,
    index: Math.min(index, Math.max(options.length - 1, 0)),
    select,
    move: setIndex,
  };
  const escape = () => {
    if (open) {
      setDismissed(props.draft);

      return;
    }

    if (activeStatus(props.view.status) && !props.pending) props.abort();
  };
  const keydown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || pickerKey(event, picker)) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      escape();

      return;
    }

    submitKey(event, props);
  };

  return {
    picker,
    keydown,
    change: (text: string) => {
      props.setDraft(text);
      setIndex(0);
    },
  };
}

function CommandPicker({ picker }: { picker: PickerState }) {
  if (!picker.open) return null;

  return (
    <div
      id="slash-command-picker"
      className="absolute inset-x-0 bottom-[calc(100%+0.5rem)] z-15 max-h-[min(18rem,35dvh)] overflow-y-auto rounded-xl bg-base-100 p-1 shadow-[0_12px_24px_#0000004d]"
      role="listbox"
      aria-label="Slash commands"
    >
      {picker.options.map((command, index) => (
        <button
          id={`slash-command-${command.name}`}
          key={command.name}
          className="flex w-full items-start gap-3 rounded-lg bg-transparent px-3 py-[0.6rem] text-left text-base-content hover:bg-base-200 aria-selected:bg-base-200"
          role="option"
          aria-selected={picker.index === index}
          type="button"
          title={command.sourceInfo?.path}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => picker.select(command.name)}
        >
          <strong className="font-mono text-primary">/{command.name}</strong>
          <span>
            {command.description}
            <small className="block">
              {command.source} · {command.sourceInfo?.scope ?? 'unknown'}
            </small>
          </span>
        </button>
      ))}
      {!picker.options.length && (
        <p id="slash-command-empty" className="p-3 text-muted">
          No commands match this session.
        </p>
      )}
    </div>
  );
}

function Queue({ view }: { view: SessionView }) {
  return (
    <>
      {!!view.queue?.steering.length && (
        <section
          id="queued-steering"
          className="mb-2 max-h-36 overflow-y-auto rounded-lg bg-base-200 px-3 py-[0.6rem] [&_p]:whitespace-pre-wrap [&_p+p]:mt-2 [&_small]:mt-[0.3rem] [&_small]:block"
          aria-label="Queued steering message"
          role="status"
        >
          {view.queue.steering.map((text, index) => (
            <p key={index}>{text}</p>
          ))}
          <small>Esc to abort and restore queue</small>
        </section>
      )}
      {!!view.queue?.followUp.length && (
        <section
          id="queued-follow-up"
          className="mb-2 max-h-36 overflow-y-auto rounded-lg bg-base-200 px-3 py-[0.6rem] [&_p]:whitespace-pre-wrap [&_p+p]:mt-2 [&_strong]:text-xs [&_strong]:text-warning"
          role="status"
        >
          <strong>Up next</strong>
          {view.queue.followUp.map((text, index) => (
            <p key={index}>{text}</p>
          ))}
        </section>
      )}
      {view.commands_error && (
        <p id="command-discovery-error" className="text-xs text-warning" role="status">
          {view.commands_error}
        </p>
      )}
    </>
  );
}

function composerAction(active: boolean, hasDraft: boolean) {
  if (!active) return { label: 'Send', icon: ArrowUp };
  if (hasDraft) return { label: 'Queue', icon: ListPlus };

  return { label: 'Stop', icon: Square };
}

function ComposerToolbar({ props }: { props: ComposerProps }) {
  const active = activeStatus(props.view.status);
  const hasDraft = Boolean(props.draft.trim());
  const { label, icon } = composerAction(active, hasDraft);
  const stopping = label === 'Stop';
  const Icon = props.pending ? LoaderCircle : icon;

  return (
    <div className="flex flex-wrap items-center justify-end gap-2 sm:flex-nowrap">
      {props.setAllowGlobalMemoryWrite && (
        <label className="mr-auto flex min-w-0 items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={props.allowGlobalMemoryWrite ?? false}
            onChange={(event) => props.setAllowGlobalMemoryWrite?.(event.target.checked)}
            disabled={props.pending}
          />
          Allow global memory changes for this message
        </label>
      )}
      <button
        id="composer-action"
        className="relative inline-flex size-9 shrink-0 items-center justify-center gap-[0.45rem] rounded-full border border-transparent bg-primary p-0 text-sm font-semibold text-primary-content after:absolute after:-inset-1 after:rounded-full enabled:hover:bg-primary/90"
        aria-label={label}
        aria-busy={props.pending}
        title={label}
        disabled={props.pending || (!active && !hasDraft)}
        type={stopping ? 'button' : 'submit'}
        onClick={stopping ? props.stop : undefined}
      >
        <Icon size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Render the message editor, command picker, queue, and session controls.
 * @param props - Session state, draft, and action callbacks.
 * @returns The conversation composer footer.
 */
export function Composer(props: ComposerProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const { picker, keydown, change } = useComposerKeyboard(props, input);
  const active = activeStatus(props.view.status);
  const selected = picker.options[picker.index];

  return (
    <footer className="shrink-0 px-2 py-[0.65rem] sm:px-5 sm:py-3 lg:px-8 lg:pt-3 lg:pb-[0.65rem]">
      <div className="mx-auto max-w-3xl">
        <Queue view={props.view} />
        <form
          id="composer-form"
          className="relative"
          onSubmit={(event) => {
            event.preventDefault();
            props.send();
          }}
        >
          <CommandPicker picker={picker} />
          <div
            id="composer-box"
            className="rounded-3xl bg-base-200 p-[0.65rem] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary sm:px-4 sm:pt-3 sm:pb-[0.4rem]"
          >
            <textarea
              ref={input}
              id="composer-message"
              className="min-h-10 max-h-48 resize-none border-0 bg-transparent p-0 leading-[1.7] focus-visible:outline-none"
              name="message"
              aria-label="Message"
              aria-controls={picker.open ? 'slash-command-picker' : undefined}
              aria-expanded={picker.open}
              aria-activedescendant={
                picker.open && selected ? `slash-command-${selected.name}` : undefined
              }
              rows={1}
              placeholder={`Message ${props.name || 'Pi'}…`}
              value={props.draft}
              onChange={(event) => change(event.target.value)}
              onKeyDown={keydown}
            />
            <ComposerToolbar props={props} />
          </div>
          <div className="mt-[0.3rem] flex flex-wrap items-center justify-between gap-1 [&_small]:hidden [&_small]:text-[0.65rem] sm:[&_small]:block">
            <small>
              {active
                ? 'Enter to queue · Esc to abort and restore queue · Shift + Enter for a new line'
                : 'Enter to send · Shift + Enter for a new line'}
            </small>
          </div>
        </form>
      </div>
    </footer>
  );
}

interface DialogProps {
  dialog: ExtensionDialog;
  pending: boolean;
  /**
   * Submit an extension response or cancellation.
   * @param response - Response correlated with the pending dialog ID.
   * @returns Nothing.
   */
  respond: (response: DialogResponse) => void;
}

function DialogInput({ dialog, pending, respond }: DialogProps) {
  const [value, setValue] = useState(dialog.prefill || '');
  const base = { type: 'extension_ui_response' as const, id: dialog.id };

  return (
    <form
      id="dialog-form"
      className="mt-[0.6rem]"
      onSubmit={(event) => {
        event.preventDefault();
        respond({ ...base, value });
      }}
    >
      <label className="flex min-w-0 flex-col gap-2 [&>span]:text-xs [&>span]:text-muted">
        <span>{dialog.method === 'editor' ? 'Editor' : 'Your response'}</span>
        <textarea
          aria-label="Your response"
          rows={dialog.method === 'editor' ? 5 : 1}
          placeholder={dialog.placeholder}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          className="inline-flex min-h-8 items-center justify-center gap-[0.45rem] rounded-lg border border-transparent bg-primary px-[0.65rem] py-[0.35rem] text-xs font-semibold text-primary-content enabled:hover:bg-primary/90"
          disabled={pending}
        >
          Submit
        </button>
        <button
          type="button"
          className="inline-flex min-h-8 items-center justify-center gap-[0.45rem] rounded-lg border border-transparent bg-transparent px-[0.65rem] py-[0.35rem] text-xs font-semibold text-base-content enabled:hover:bg-base-content/6"
          disabled={pending}
          onClick={() => respond({ ...base, cancelled: true })}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Render an extension's select, confirmation, input, or editor request.
 * @param props - Pending dialog, submission state, and response callback.
 * @returns Controls that submit a correlated response or cancellation.
 */
export function AgentDialog({ dialog, pending, respond }: DialogProps) {
  const base = { type: 'extension_ui_response' as const, id: dialog.id };

  return (
    <section
      id="agent-dialog"
      className="max-h-[40dvh] overflow-y-auto bg-warning/5 p-3 sm:px-8 sm:py-4"
      aria-labelledby="dialog-title"
    >
      <div className="mx-auto max-w-3xl">
        <h2 id="dialog-title" className="mb-[0.4rem] text-[0.9rem]">
          {dialog.title || 'Bot needs input'}
        </h2>
        {dialog.message && <p className="text-muted">{dialog.message}</p>}
        {dialog.method === 'select' && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {dialog.options?.map((option, index) => (
              <button
                id={`dialog-option-${index}`}
                type="button"
                className="inline-flex min-h-8 items-center justify-center gap-[0.45rem] rounded-lg bg-base-100 px-[0.65rem] py-[0.35rem] text-xs font-semibold text-base-content enabled:hover:bg-base-content/6"
                disabled={pending}
                key={option}
                onClick={() => respond({ ...base, value: option })}
              >
                {option}
              </button>
            ))}
            <button
              id="dialog-cancel"
              type="button"
              className="inline-flex min-h-8 items-center justify-center gap-[0.45rem] rounded-lg border border-transparent bg-transparent px-[0.65rem] py-[0.35rem] text-xs font-semibold text-base-content enabled:hover:bg-base-content/6"
              disabled={pending}
              onClick={() => respond({ ...base, cancelled: true })}
            >
              Cancel
            </button>
          </div>
        )}
        {dialog.method === 'confirm' && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              id="dialog-confirm"
              type="button"
              className="inline-flex min-h-8 items-center justify-center gap-[0.45rem] rounded-lg border border-transparent bg-primary px-[0.65rem] py-[0.35rem] text-xs font-semibold text-primary-content enabled:hover:bg-primary/90"
              disabled={pending}
              onClick={() => respond({ ...base, confirmed: true })}
            >
              Confirm
            </button>
            <button
              id="dialog-decline"
              type="button"
              className="inline-flex min-h-8 items-center justify-center gap-[0.45rem] rounded-lg border border-transparent bg-transparent px-[0.65rem] py-[0.35rem] text-xs font-semibold text-base-content enabled:hover:bg-base-content/6"
              disabled={pending}
              onClick={() => respond({ ...base, confirmed: false })}
            >
              Cancel
            </button>
          </div>
        )}
        {['input', 'editor'].includes(dialog.method) && (
          <DialogInput dialog={dialog} pending={pending} respond={respond} />
        )}
      </div>
    </section>
  );
}
