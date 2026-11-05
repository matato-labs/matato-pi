import { api, type SessionRecord, type SessionView } from '../api.js';

import { AgentDialog, Composer } from '../components/composer.js';

import { Feedback, Loading } from '../components/common.js';

import { activeStatus, Transcript } from '../components/transcript.js';

import { useConversation } from '../hooks/useConversation.js';

import { useReadAnswers } from '../hooks/useReadAnswers.js';

function SessionNotices({ view }: { view: SessionView }) {
  return (
    <>
      {view.status === 'starting' && (
        <p
          id="starting-session"
          className="my-3 rounded-lg bg-base-200 px-4 py-3 [overflow-wrap:anywhere]"
          role="status"
        >
          Starting Pi…
        </p>
      )}
      {view.status === 'interrupted' && (
        <p
          id="interrupted-run"
          className="my-3 rounded-lg bg-warning/5 px-4 py-3 text-warning [overflow-wrap:anywhere]"
          role="status"
        >
          The previous run was interrupted. Completed history was restored; prompts were not
          replayed.
        </p>
      )}
      {view.notices
        ?.filter((notice) => notice.type === 'warning' || notice.type === 'error')
        .map((notice, index) => (
          <p
            key={index}
            className={
              notice.type === 'error'
                ? 'my-3 rounded-lg bg-error/6 px-4 py-3 text-error [overflow-wrap:anywhere]'
                : 'my-3 rounded-lg bg-warning/5 px-4 py-3 text-warning [overflow-wrap:anywhere]'
            }
            role={notice.type === 'error' ? 'alert' : 'status'}
          >
            {notice.message}
          </p>
        ))}
    </>
  );
}

function ConversationFeedback({ state }: { state: ReturnType<typeof useConversation> }) {
  return (
    <div id="session-error" className="px-3 empty:hidden sm:px-6">
      <Feedback error={state.action.error || state.session.error} />
    </div>
  );
}

function ConversationComposer({
  state,
  name,
}: {
  state: ReturnType<typeof useConversation>;
  name?: string;
}) {
  const { view, draft, action } = state;

  if (!view) return null;

  return (
    <Composer
      view={view}
      name={name}
      draft={draft.draft}
      setDraft={draft.setDraft}
      pending={action.pending}
      allowGlobalMemoryWrite={state.memoryPermission.allowed}
      setAllowGlobalMemoryWrite={state.memoryPermission.set}
      send={state.send}
      stop={state.stop}
      abort={state.abort}
    />
  );
}

function ArchivedConversationControls({ state }: { state: ReturnType<typeof useConversation> }) {
  return (
    <div className="my-3 rounded-lg bg-warning/5 px-4 py-3 text-warning [overflow-wrap:anywhere]">
      <p role="status">This bot is archived. Conversation history is read-only.</p>
      {state.view && activeStatus(state.view.status) && (
        <button
          className="inline-flex min-h-8 items-center justify-center gap-[0.45rem] rounded-lg bg-base-100 px-[0.65rem] py-[0.35rem] text-xs font-semibold text-base-content enabled:hover:bg-base-content/6"
          type="button"
          disabled={state.action.pending}
          onClick={state.stop}
        >
          Stop
        </button>
      )}
    </div>
  );
}

function ConversationLoading({
  session,
}: {
  session: ReturnType<typeof useConversation>['session'];
}) {
  return (
    <div className="p-8">
      <Feedback error={session.error} />
      {session.error ? (
        <button
          className="inline-flex min-h-10 items-center justify-center gap-[0.45rem] rounded-lg bg-base-200 px-[0.9rem] py-[0.55rem] text-sm font-semibold text-base-content enabled:hover:bg-base-content/6"
          type="button"
          onClick={() => void session.refresh()}
        >
          Retry
        </button>
      ) : (
        <Loading label="Loading conversation…" />
      )}
    </div>
  );
}

/**
 * Render a live conversation with extension dialogs and archive-aware controls.
 * @param props - Session ID, agent label, read-only state, and metadata callback.
 * @returns Loading feedback or the transcript and conversation controls.
 */
export function Conversation({
  id,
  name,
  readOnly = false,
  visible = true,
  onRead,
  onMetadata,
}: {
  id: string;
  name?: string;
  readOnly?: boolean;
  visible?: boolean;
  onRead?: () => void;
  onMetadata: (metadata: SessionRecord) => void;
}) {
  const state = useConversation(id, onMetadata);
  const { session, view, action } = state;
  const readError = useReadAnswers(
    id,
    session.snapshot?.metadata?.unread_turn_ids,
    visible && !!view,
    onRead,
  );

  if (!view) return <ConversationLoading session={session} />;

  return (
    <>
      {session.connection !== 'live' && (
        <p
          id="connection-status"
          role="status"
          className="bg-base-200 px-6 py-[0.45rem] text-xs text-warning"
        >
          {session.connection === 'connecting'
            ? 'Connecting to live updates…'
            : 'Connection lost. Attempting to reconnect…'}
        </p>
      )}
      <Transcript view={view}>{!readOnly && <SessionNotices view={view} />}</Transcript>
      <ConversationFeedback state={state} />
      <Feedback error={readError} />
      {view.dialog && (
        <AgentDialog
          key={view.dialog.id}
          dialog={view.dialog}
          pending={action.pending}
          respond={(response) =>
            void action.run(async () => {
              await api.respond(id, response);
              await session.refresh();
            })
          }
        />
      )}
      {readOnly ? (
        <ArchivedConversationControls state={state} />
      ) : (
        <ConversationComposer state={state} name={name} />
      )}
    </>
  );
}
