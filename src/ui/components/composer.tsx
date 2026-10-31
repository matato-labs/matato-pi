import { useRef, useState, type KeyboardEvent, type RefObject } from 'react';

import { ArrowUp, Square } from 'lucide-react';

import type {
  ExtensionDialog,
  DialogResponse,
  Model,
  SessionView,
  SlashCommand,
  ThinkingLevel,
} from '../api.js';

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
  models: Array<Model>;
  levels: Array<ThinkingLevel>;
  /**
   * Select the session model.
   * @param value - Provider/model ID from the model choices.
   * @returns Nothing.
   */
  setModel: (value: string) => void;

  /**
   * Select the session's thinking level.
   * @param level - Level supported by the selected model.
   * @returns Nothing.
   */
  setThinking: (level: ThinkingLevel) => void;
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
      className="commandPicker"
      role="listbox"
      aria-label="Slash commands"
    >
      {picker.options.map((command, index) => (
        <button
          id={`slash-command-${command.name}`}
          key={command.name}
          role="option"
          aria-selected={picker.index === index}
          type="button"
          title={command.sourceInfo?.path}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => picker.select(command.name)}
        >
          <strong>/{command.name}</strong>
          <span>
            {command.description}
            <small>
              {command.source} · {command.sourceInfo?.scope ?? 'unknown'}
            </small>
          </span>
        </button>
      ))}
      {!picker.options.length && <p id="slash-command-empty">No commands match this session.</p>}
    </div>
  );
}

function Queue({ view }: { view: SessionView }) {
  return (
    <>
      {!!view.queue?.steering.length && (
        <section
          id="queued-steering"
          className="queue"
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
        <section id="queued-follow-up" className="queue followUp" role="status">
          <strong>Up next</strong>
          {view.queue.followUp.map((text, index) => (
            <p key={index}>{text}</p>
          ))}
        </section>
      )}
      {view.commands_error && (
        <p id="command-discovery-error" className="warningText" role="status">
          {view.commands_error}
        </p>
      )}
    </>
  );
}

function ModelControls({ props }: { props: ComposerProps }) {
  if (['stopped', 'interrupted', 'failed'].includes(props.view.status)) return null;

  const modelValue = props.view.model ? `${props.view.model.provider}/${props.view.model.id}` : '';

  return (
    <div className="modelControls">
      {props.models.length > 0 && (
        <select
          id="model-select"
          aria-label="Model"
          value={modelValue}
          onChange={(event) => props.setModel(event.target.value)}
          disabled={props.pending}
        >
          <option value="" disabled>
            Select model
          </option>
          {props.models.map((model) => (
            <option key={`${model.provider}/${model.id}`} value={`${model.provider}/${model.id}`}>
              {model.name || model.id}
            </option>
          ))}
        </select>
      )}
      {props.levels.length > 0 && (
        <select
          id="thinking-level-select"
          aria-label="Thinking level"
          value={props.view.thinking_level || ''}
          disabled={props.pending}
          onChange={(event) => props.setThinking(event.target.value as ThinkingLevel)}
        >
          <option value="" disabled>
            Thinking
          </option>
          {props.levels.map((level) => (
            <option key={level} value={level}>
              {level[0]!.toUpperCase() + level.slice(1)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function ComposerToolbar({ props }: { props: ComposerProps }) {
  const offline = ['stopped', 'interrupted', 'failed'].includes(props.view.status);

  return (
    <div className="composerToolbar">
      <ModelControls props={props} />
      <div className="composerActions">
        <button
          id="composer-send"
          className="button primary small"
          disabled={props.pending || !props.draft.trim()}
          type="submit"
        >
          <ArrowUp size={15} aria-hidden="true" />
          {props.pending ? 'Sending…' : 'Send'}
        </button>
        {!offline && (
          <button
            id="stop-button"
            className="button ghost small danger"
            type="button"
            disabled={props.pending}
            onClick={props.stop}
          >
            <Square size={13} aria-hidden="true" /> Stop
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Render the message editor, command picker, queue, and session controls.
 * @param props - Session state, draft, model choices, and action callbacks.
 * @returns The conversation composer footer.
 */
export function Composer(props: ComposerProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const { picker, keydown, change } = useComposerKeyboard(props, input);
  const active = activeStatus(props.view.status);
  const selected = picker.options[picker.index];

  return (
    <footer className="composerFooter">
      <div className="composerInner">
        <Queue view={props.view} />
        <form
          id="composer-form"
          onSubmit={(event) => {
            event.preventDefault();
            props.send();
          }}
        >
          <CommandPicker picker={picker} />
          <div id="composer-box" className="composerBox">
            <textarea
              ref={input}
              id="composer-message"
              name="message"
              aria-label="Message"
              aria-controls={picker.open ? 'slash-command-picker' : undefined}
              aria-expanded={picker.open}
              aria-activedescendant={
                picker.open && selected ? `slash-command-${selected.name}` : undefined
              }
              rows={2}
              placeholder={`Message ${props.name || 'Pi'}…`}
              value={props.draft}
              onChange={(event) => change(event.target.value)}
              onKeyDown={keydown}
            />
            <ComposerToolbar props={props} />
          </div>
          <div className="composerHelp">
            <small>
              {active
                ? 'Enter to queue · Shift + Enter for a new line'
                : 'Enter to send · Shift + Enter for a new line'}
            </small>
            {active && (
              <button
                id="abort-button"
                type="button"
                disabled={props.pending}
                className="textButton"
                onClick={props.abort}
              >
                Abort and restore queue
              </button>
            )}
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
      onSubmit={(event) => {
        event.preventDefault();
        respond({ ...base, value });
      }}
    >
      <label className="field">
        <span>{dialog.method === 'editor' ? 'Editor' : 'Your response'}</span>
        <textarea
          aria-label="Your response"
          rows={dialog.method === 'editor' ? 5 : 1}
          placeholder={dialog.placeholder}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      <div className="actions">
        <button className="button primary small" disabled={pending}>
          Submit
        </button>
        <button
          type="button"
          className="button ghost small"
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
    <section id="agent-dialog" className="agentDialog" aria-labelledby="dialog-title">
      <div className="composerInner">
        <h2 id="dialog-title">{dialog.title || 'Agent needs input'}</h2>
        {dialog.message && <p>{dialog.message}</p>}
        {dialog.method === 'select' && (
          <div className="actions">
            {dialog.options?.map((option, index) => (
              <button
                id={`dialog-option-${index}`}
                type="button"
                className="button outline small"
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
              className="button ghost small"
              disabled={pending}
              onClick={() => respond({ ...base, cancelled: true })}
            >
              Cancel
            </button>
          </div>
        )}
        {dialog.method === 'confirm' && (
          <div className="actions">
            <button
              id="dialog-confirm"
              type="button"
              className="button primary small"
              disabled={pending}
              onClick={() => respond({ ...base, confirmed: true })}
            >
              Confirm
            </button>
            <button
              id="dialog-decline"
              type="button"
              className="button ghost small"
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
