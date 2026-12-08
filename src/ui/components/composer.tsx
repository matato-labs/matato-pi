import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';

import { ArrowUp, Check, ListPlus, LoaderCircle, Pencil, Square, X } from 'lucide-react';

import type {
  Agent,
  ExtensionDialog,
  DialogResponse,
  SessionView,
  SlashCommand,
} from '../apiTypes.ts';

import { displayDocumentPrompt } from '../../shared/attachments.ts';
import { Action } from './actions.tsx';
import {
  AttachmentList,
  AttachmentPicker,
  useAttachmentControls,
  type AttachmentDraft,
} from './composerAttachments.tsx';
import { BotPicker, botOptionId, matchingBots } from './botPicker.tsx';
import { activeStatus } from './transcript.tsx';
import { DictationAction, DictationFeedback } from './composerDictation.tsx';
import { useDictation } from '../hooks/useDictation.ts';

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
  bots?: Array<Agent>;
  attachments: AttachmentDraft;
  draft: string;
  appendTranscript: (text: string) => void;
  visible?: boolean;
  /**
   * Replace the editor text.
   * @param text - New draft.
   * @returns Nothing.
   */
  setDraft: (text: string) => void;
  pending: boolean;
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

  /** Remove a queued turn and optionally restore its text for editing. */
  removeQueued: (turnId: string, edit: boolean) => Promise<boolean>;
}

const mentionId = 'bot-mention-picker';

interface PickerState<T> {
  open: boolean;
  options: Array<T>;
  index: number;
  select: (option: T) => void;
  move: (index: number) => void;
}

function pickerKey<T>(event: KeyboardEvent<HTMLTextAreaElement>, picker: PickerState<T>): boolean {
  if (!picker.open || !picker.options.length) return false;

  if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();

    const step = event.key === 'ArrowDown' ? 1 : picker.options.length - 1;
    picker.move((picker.index + step) % picker.options.length);

    return true;
  }

  if (event.shiftKey || !['Enter', 'Tab'].includes(event.key)) return false;

  event.preventDefault();
  picker.select(picker.options[picker.index]!);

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
  const [caret, setCaret] = useState(props.draft.length);
  const restoreCaret = useRef<number | null>(null);

  useLayoutEffect(() => {
    const position = restoreCaret.current;
    if (position === null) return;

    restoreCaret.current = null;
    input.current?.focus();
    input.current?.setSelectionRange(position, position);
  });
  const slash = props.draft.startsWith('/') && dismissed !== props.draft;
  const query = props.draft.slice(0, caret).match(/(?:^|[\s([{])@([\p{L}\p{M}\p{N}_-]*)$/u)?.[1];
  const bots = matchingBots(props.bots ?? [], query ?? '');
  const replace = (next: string, position: number) => {
    restoreCaret.current = position;
    props.setDraft(next);
    setDismissed(next);
    setCaret(position);
  };
  const picker: PickerState<SlashCommand> = {
    open: slash,
    options,
    index: Math.min(index, Math.max(options.length - 1, 0)),
    select: (command) =>
      replace(props.draft.replace(/^\/\S*/, `/${command.name}`), command.name.length + 1),
    move: setIndex,
  };
  const mentions: PickerState<Agent> = {
    open: !slash && query !== undefined && dismissed !== props.draft,
    options: bots,
    index: Math.min(index, Math.max(bots.length - 1, 0)),
    select: (bot) => {
      const before = props.draft.slice(0, caret - (query?.length ?? 0) - 1);
      const after = props.draft.slice(caret).replace(/^[\p{L}\p{M}\p{N}_-]*/u, '');
      const name = /^[\p{L}\p{M}\p{N}_-]+$/u.test(bot.name) ? bot.name : JSON.stringify(bot.name);
      const prefix = `${before}@${name}${after ? '' : ' '}`;
      replace(prefix + after, prefix.length);
    },
    move: setIndex,
  };
  const escape = () => {
    if (slash || mentions.open) {
      setDismissed(props.draft);

      return;
    }

    if (activeStatus(props.view.status) && !props.pending) props.abort();
  };
  const keydown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || pickerKey(event, picker) || pickerKey(event, mentions))
      return;

    if (event.key === 'Escape') {
      event.preventDefault();
      escape();

      return;
    }

    submitKey(event, props);
  };

  return {
    picker,
    mentions,
    keydown,
    moveCaret: (position: number) => {
      if (position !== caret) setIndex(0);
      setCaret(position);
    },
    change: (field: HTMLTextAreaElement) => {
      props.setDraft(field.value);
      setCaret(field.selectionStart);
      setDismissed(null);
      setIndex(0);
    },
  };
}

function CommandPicker({
  picker,
  pending,
}: {
  picker: PickerState<SlashCommand>;
  pending: boolean;
}) {
  if (!picker.open) return null;

  return (
    <div
      id="slash-command-picker"
      className="absolute inset-x-0 bottom-[calc(100%+0.5rem)] z-15 max-h-[min(18rem,calc(var(--workspace-height,100dvh)*0.35))] overflow-y-auto rounded-xl bg-base-100 p-1 shadow-[0_12px_24px_#0000004d]"
      role="listbox"
      aria-label="Slash commands"
    >
      {picker.options.map((command, index) => (
        <div
          id={`slash-command-${command.name}`}
          key={command.name}
          className="flex w-full items-start gap-3 rounded-lg bg-transparent px-3 py-[0.6rem] text-left text-base-content hover:bg-base-200 aria-selected:bg-base-200"
          role="option"
          aria-selected={picker.index === index}
          title={command.sourceInfo?.path}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => picker.select(command)}
        >
          <strong className="font-mono text-primary">/{command.name}</strong>
          <span>
            {command.description}
            <small className="block">
              {command.source} · {command.sourceInfo?.scope ?? 'unknown'}
            </small>
          </span>
        </div>
      ))}
      {!picker.options.length && (
        <p id="slash-command-empty" className="p-3 text-muted" role="status">
          {pending ? 'Loading commands…' : 'No commands match this session.'}
        </p>
      )}
    </div>
  );
}

function Queue({
  view,
  pending,
  removeQueued,
}: Pick<ComposerProps, 'view' | 'pending' | 'removeQueued'>) {
  const turns = view.queued_turns ?? [];
  const offset = (view.queue?.followUp.length ?? 0) - turns.length;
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
          className="mb-2 max-h-36 overflow-y-auto rounded-lg bg-base-200 px-3 py-[0.6rem] [&>div+div]:mt-2 [&_p]:whitespace-pre-wrap [&_strong]:text-xs [&_strong]:text-warning"
          role="status"
        >
          <strong>Up next</strong>
          {view.queue.followUp.map((text, index) => {
            const turn = turns[index - offset];

            return (
              <div key={turn?.id ?? index} className="flex items-start gap-2">
                <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {displayDocumentPrompt(text)}
                  {turn?.hasImages && (
                    <small className="block">
                      Cannot edit queued images. To replace them, cancel and attach them again.
                    </small>
                  )}
                </p>
                {turn && (
                  <div className="flex shrink-0">
                    {!turn.hasImages && (
                      <Action
                        label="Edit queued message"
                        icon={Pencil}
                        iconOnly
                        className="[&_span]:hidden"
                        aria-busy={pending}
                        onClick={() => void removeQueued(turn.id, true)}
                      />
                    )}
                    <Action
                      label="Cancel queued message"
                      icon={X}
                      iconOnly
                      className="[&_span]:hidden"
                      aria-busy={pending}
                      onClick={() => void removeQueued(turn.id, false)}
                    />
                  </div>
                )}
              </div>
            );
          })}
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

function ComposerToolbar({ props }: { props: ComposerProps }) {
  const active = activeStatus(props.view.status);
  const hasDraft = Boolean(props.draft.trim() || props.attachments.files.length);

  return (
    <div className="flex flex-wrap items-center justify-end gap-2 sm:flex-nowrap">
      {active && (
        <Action label="Stop" icon={Square} aria-busy={props.pending} onClick={props.stop} />
      )}
      {(!active || hasDraft) && (
        <Action
          id="composer-action"
          label={active ? 'Queue follow-up' : 'Send'}
          icon={props.pending ? LoaderCircle : active ? ListPlus : ArrowUp}
          appearance="primary"
          iconOnly
          className="shrink-0 rounded-full! [&>span]:hidden"
          aria-busy={props.pending}
          disabled={!hasDraft}
          type="submit"
        />
      )}
    </div>
  );
}

function pickerAccessibility(picker: PickerState<SlashCommand>, mentions: PickerState<Agent>) {
  if (mentions.open) {
    const bot = mentions.options[mentions.index];

    return {
      'aria-controls': mentionId,
      'aria-expanded': true,
      'aria-activedescendant': bot && botOptionId(mentionId, bot),
    };
  }

  const command = picker.options[picker.index];

  return {
    'aria-controls': picker.open ? 'slash-command-picker' : undefined,
    'aria-expanded': picker.open,
    'aria-activedescendant': picker.open && command ? `slash-command-${command.name}` : undefined,
  };
}

/**
 * Render the message editor, command picker, queue, and session controls.
 * @param props - Session state, draft, and action callbacks.
 * @returns The conversation composer footer.
 */
export function Composer(props: ComposerProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const attachments = useAttachmentControls(props.attachments, props.pending);
  const dictation = useDictation(props.appendTranscript, props.visible ?? true);
  const { picker, mentions, keydown, moveCaret, change } = useComposerKeyboard(props, input);
  const active = activeStatus(props.view.status);

  useLayoutEffect(() => {
    if (!input.current || globalThis.CSS?.supports?.('field-sizing', 'content')) return;
    input.current.style.height = 'auto';
    input.current.style.height = `${input.current.scrollHeight}px`;
  }, [props.draft]);

  return (
    <footer className="shrink-0 px-2 py-[0.65rem] sm:px-5 sm:py-3 lg:px-8 lg:pt-3 lg:pb-[0.65rem]">
      <div className="mx-auto max-w-3xl">
        <Queue
          view={props.view}
          pending={props.pending}
          removeQueued={async (turnId, edit) => {
            const removed = await props.removeQueued(turnId, edit);
            if (removed) input.current?.focus();
            return removed;
          }}
        />
        <form
          id="composer-form"
          className="relative"
          {...attachments.dropHandlers}
          onSubmit={(event) => {
            event.preventDefault();
            if (!props.pending) props.send();
          }}
        >
          <CommandPicker picker={picker} pending={props.pending} />
          {mentions.open && (
            <BotPicker
              id={mentionId}
              label="Bot mentions"
              bots={mentions.options}
              index={mentions.index}
              select={mentions.select}
              className="absolute inset-x-0 bottom-[calc(100%+0.5rem)] z-15 shadow-[0_12px_24px_#0000004d]"
            />
          )}
          <AttachmentList
            draft={props.attachments}
            controls={attachments}
            pending={props.pending}
          />
          <div
            id="composer-box"
            data-dragging={attachments.dragging || undefined}
            className="flex items-end gap-2 rounded-3xl border border-base-content/15 bg-base-300 p-1.5 pl-4 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary data-[dragging]:border-primary data-[dragging]:bg-base-200"
          >
            <AttachmentPicker controls={attachments} pending={props.pending} />
            <textarea
              ref={input}
              id="composer-message"
              className="min-h-11 max-h-[min(20rem,calc(var(--workspace-height,100dvh)*0.4))] min-w-0 flex-1 [field-sizing:content] resize-none overflow-y-auto border-0 bg-transparent px-0 py-2.5 leading-6 focus-visible:outline-none max-[900px]:text-base"
              name="message"
              aria-label={props.view.dialog ? 'Queue follow-up' : 'Message'}
              {...pickerAccessibility(picker, mentions)}
              rows={1}
              placeholder={`Message ${props.name || 'Pi'}…`}
              value={props.draft}
              onChange={(event) => change(event.currentTarget)}
              onSelect={(event) => moveCaret(event.currentTarget.selectionStart)}
              onKeyDown={keydown}
            />
            <DictationAction dictation={dictation} />
            <ComposerToolbar props={props} />
          </div>
          <DictationFeedback dictation={dictation} />
          {props.view.dialog && (
            <p className="mt-2 text-sm text-muted">
              This follow-up does not answer the request above.
            </p>
          )}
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
        if (!pending) respond({ ...base, value });
      }}
    >
      <label className="flex min-w-0 flex-col gap-2 [&>span]:text-xs [&>span]:text-muted">
        <span>{dialog.method === 'editor' ? 'Editor' : 'Your response'}</span>
        <textarea
          aria-label="Your response"
          disabled={pending}
          rows={dialog.method === 'editor' ? 5 : 1}
          placeholder={dialog.placeholder}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Action
          label="Send response"
          icon={ArrowUp}
          appearance="primary"
          type="submit"
          aria-busy={pending}
        />
        <Action
          label="Cancel"
          icon={X}
          aria-busy={pending}
          onClick={() => respond({ ...base, cancelled: true })}
        />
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
  const section = useRef<HTMLElement>(null);
  const focused = useRef(false);
  const base = { type: 'extension_ui_response' as const, id: dialog.id };

  useLayoutEffect(() => {
    const previous = document.activeElement;
    const current = section.current;

    return () => {
      if (
        (current?.contains(document.activeElement) ||
          (focused.current && document.activeElement === document.body)) &&
        previous instanceof HTMLElement &&
        previous.isConnected
      )
        previous.focus();
    };
  }, [dialog.id]);

  return (
    <section
      id="agent-dialog"
      ref={section}
      onFocusCapture={() => {
        focused.current = true;
      }}
      onBlurCapture={(event) => {
        if (event.relatedTarget) focused.current = false;
      }}
      className="max-h-[40dvh] overflow-y-auto bg-warning/5 p-3 sm:px-8 sm:py-4"
      aria-labelledby="dialog-title"
    >
      <p role="status" className="mx-auto max-w-3xl text-sm text-muted">
        {pending ? 'Sending response…' : 'Answer this request using these controls.'}
      </p>
      <div className="mx-auto max-w-3xl" aria-busy={pending}>
        <h2 id="dialog-title" className="mb-[0.4rem] text-[0.9rem]">
          {dialog.title || 'Bot needs input'}
        </h2>
        {dialog.message && <p className="text-muted">{dialog.message}</p>}
        {dialog.method === 'select' && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {dialog.options?.map((option, index) => (
              <Action
                id={`dialog-option-${index}`}
                label={option}
                icon={Check}
                appearance="primary"
                aria-busy={pending}
                key={`${option}-${index}`}
                onClick={() => respond({ ...base, value: option })}
              />
            ))}
            <Action
              id="dialog-cancel"
              label="Cancel"
              icon={X}
              aria-busy={pending}
              onClick={() => respond({ ...base, cancelled: true })}
            />
          </div>
        )}
        {dialog.method === 'confirm' && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Action
              id="dialog-confirm"
              label="Confirm"
              icon={Check}
              appearance="primary"
              aria-busy={pending}
              onClick={() => respond({ ...base, confirmed: true })}
            />
            <Action
              id="dialog-decline"
              label="Decline"
              icon={X}
              aria-busy={pending}
              onClick={() => respond({ ...base, confirmed: false })}
            />
          </div>
        )}
        {['input', 'editor'].includes(dialog.method) && (
          <DialogInput dialog={dialog} pending={pending} respond={respond} />
        )}
      </div>
    </section>
  );
}
