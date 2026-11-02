import { useRef, useState, type KeyboardEvent } from 'react';

import { groupsApi, type Group, type GroupMember, type GroupSend } from '../groupsApi.js';

import { Feedback, useAction } from './common.js';

import { promptError } from './composer.js';

import { groupRecipients, mentionToken } from './groupMentions.js';

function composingKey(event: KeyboardEvent<HTMLTextAreaElement>, composing: boolean): boolean {
  return composing || event.nativeEvent.isComposing || event.keyCode === 229;
}

function useMentionEditor(members: Array<GroupMember>) {
  const [draft, setDraft] = useState('');
  const [cursor, setCursor] = useState(0);
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const retry = useRef<GroupSend | null>(null);
  const query = draft.slice(0, cursor).match(/(?:^|\s)@([^@\n[\]()/]*?)$/);
  const open = !!query && !dismissed;
  const options = members.filter(
    (member) =>
      !member.archived_at && member.name.toLowerCase().includes((query?.[1] ?? '').toLowerCase()),
  );
  const selected = Math.min(index, Math.max(0, options.length - 1));

  const change = (text: string, position = text.length) => {
    setDraft(text);
    setCursor(position);
    setIndex(0);
    setDismissed(false);
    retry.current = null;
  };

  const choose = (member: GroupMember) => {
    if (!query) return;

    const start = cursor - query[1]!.length - 1;
    const token = `${mentionToken(member)} `;
    const position = start + token.length;
    change(draft.slice(0, start) + token + draft.slice(cursor), position);
    queueMicrotask(() => {
      input.current?.focus();
      input.current?.setSelectionRange(position, position);
    });
  };

  const pickerKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open) return false;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);

      return true;
    }

    if (['ArrowDown', 'ArrowUp'].includes(event.key) && options.length) {
      event.preventDefault();
      setIndex((selected + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);

      return true;
    }

    return false;
  };

  const keydown = (event: KeyboardEvent<HTMLTextAreaElement>, send: () => void) => {
    if (composingKey(event, composing.current)) return;
    if (pickerKey(event)) return;
    if (event.key !== 'Enter' || event.shiftKey) return;

    event.preventDefault();

    if (open) {
      if (options[selected]) choose(options[selected]);

      return;
    }

    send();
  };

  return {
    draft,
    cursor,
    setCursor,
    input,
    composing,
    retry,
    open,
    options,
    selected,
    change,
    choose,
    keydown,
  };
}

function MentionPicker({ editor }: { editor: ReturnType<typeof useMentionEditor> }) {
  if (!editor.open) return null;

  return (
    <div
      id="group-mention-picker"
      className="commandPicker"
      role="listbox"
      aria-label="Mention a bot"
    >
      {editor.options.map((member, index) => (
        <button
          key={member.agent_id}
          id={`group-mention-${member.agent_id}`}
          type="button"
          role="option"
          aria-selected={index === editor.selected}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor.choose(member)}
        >
          {member.name}
        </button>
      ))}
      {!editor.options.length && <p>No active members match.</p>}
    </div>
  );
}

type MentionEditor = ReturnType<typeof useMentionEditor>;

function MentionInput({
  editor,
  disabled,
  send,
}: {
  editor: MentionEditor;
  disabled: boolean;
  send: () => void;
}) {
  return (
    <>
      <label className="srOnly" htmlFor="group-message">
        Group message
      </label>
      <textarea
        id="group-message"
        ref={editor.input}
        value={editor.draft}
        disabled={disabled}
        rows={3}
        aria-describedby="group-message-help"
        aria-controls={editor.open ? 'group-mention-picker' : undefined}
        aria-expanded={editor.open}
        aria-activedescendant={
          editor.open && editor.options.length
            ? `group-mention-${editor.options[editor.selected]!.agent_id}`
            : undefined
        }
        onChange={(event) => editor.change(event.target.value, event.target.selectionStart)}
        onSelect={(event) => editor.setCursor(event.currentTarget.selectionStart)}
        onCompositionStart={() => {
          editor.composing.current = true;
        }}
        onCompositionEnd={() => {
          editor.composing.current = false;
        }}
        onKeyDown={(event) => editor.keydown(event, send)}
      />
    </>
  );
}

function Recipients({
  editor,
  disabled,
  group,
}: {
  editor: MentionEditor;
  disabled: boolean;
  group: Group;
}) {
  const recipients = groupRecipients(editor.draft, group.members);

  return (
    <div className="groupRecipients" aria-label="Recipients">
      {recipients.mentions
        .filter(
          (mention, index, all) => all.findIndex((value) => value.id === mention.id) === index,
        )
        .map((mention) => (
          <button
            key={mention.id}
            className="button outline"
            type="button"
            disabled={disabled}
            aria-label={`Remove mention for ${mention.name}`}
            onClick={() =>
              editor.change(
                recipients.mentions
                  .filter((value) => value.id === mention.id)
                  .reduce((text, value) => text.split(value.token).join(''), editor.draft),
              )
            }
          >
            {mention.name} · Remove
          </button>
        ))}
    </div>
  );
}

/** A failed request keeps its payload and key until the user edits the draft. */
function useGroupSend(group: Group, readOnly: boolean, editor: MentionEditor, sent: () => void) {
  const action = useAction();
  const sending = useRef(false);
  const recipients = groupRecipients(editor.draft, group.members);
  const disabled = readOnly || action.pending;

  const send = () => {
    if (disabled || sending.current || editor.composing.current) return;

    const error = recipients.error || promptError(editor.draft);

    if (error) {
      action.setError(error);

      return;
    }

    const request = editor.retry.current ?? {
      message: editor.draft.trim(),
      recipient_ids: recipients.ids,
      request_key: crypto.randomUUID(),
    };
    editor.retry.current = request;
    sending.current = true;
    void action
      .run(async () => {
        await groupsApi.send(group.id, request);
        editor.change('');
        sent();
      })
      .finally(() => {
        sending.current = false;
      });
  };

  return { send, action, recipients, disabled };
}

export function GroupComposer({
  group,
  readOnly,
  sent,
}: {
  group: Group;
  readOnly: boolean;
  sent: () => void;
}) {
  const editor = useMentionEditor(group.members);
  const { send, action, recipients, disabled } = useGroupSend(group, readOnly, editor, sent);

  return (
    <footer className="composerFooter groupComposer">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
        aria-label="Group message form"
      >
        <div className="composerBox">
          <p id="group-message-help" className="muted">
            Use @ to choose recipients. Only mentioned bots reply. Shift+Enter adds a line.
          </p>
          <MentionPicker editor={editor} />
          <MentionInput editor={editor} disabled={disabled} send={send} />
          <Recipients editor={editor} disabled={disabled} group={group} />
          <div className="composerToolbar">
            <span className="muted">
              {readOnly ? 'Archived group · read-only' : `${recipients.ids.length} recipients`}
            </span>
            <button className="button primary" type="submit" disabled={disabled}>
              {action.pending ? 'Sending…' : 'Send group message'}
            </button>
          </div>
        </div>
        <Feedback error={action.error} />
      </form>
    </footer>
  );
}
