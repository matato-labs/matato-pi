import { api, type SessionRecord, type SessionView } from '../api.js';

import { AgentDialog, Composer } from '../components/composer.js';

import { Feedback, Loading } from '../components/common.js';

import { activeStatus, Transcript } from '../components/transcript.js';

import { useConversation, withCurrentModel } from '../hooks/useConversation.js';

function SessionNotices({
  view,
  resume,
  pending,
}: {
  view: SessionView;
  resume: () => void;
  pending: boolean;
}) {
  return (
    <>
      {view.status === 'starting' && (
        <p id="starting-session" className="feedback" role="status">
          Starting Pi…
        </p>
      )}
      {view.status === 'interrupted' && (
        <p id="interrupted-run" className="feedback warning" role="status">
          The previous run was interrupted. Completed history was restored; prompts were not
          replayed.
        </p>
      )}
      {['stopped', 'interrupted', 'failed'].includes(view.status) && (
        <div id="offline-session" className="feedback offline">
          <p>Conversation is offline. Send a message to continue, or resume Pi.</p>
          <button
            id="resume-button"
            className="button outline small"
            type="button"
            disabled={pending}
            onClick={resume}
          >
            Resume
          </button>
        </div>
      )}
      {view.notices
        ?.filter((notice) => notice.type === 'warning' || notice.type === 'error')
        .map((notice, index) => (
          <p
            key={index}
            className={`feedback ${notice.type}`}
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
    <div id="session-error" className="conversationFeedback">
      <Feedback error={state.action.error || state.session.error} />
      {state.catalog.error && (
        <p role="status" className="warningText">
          Models unavailable: {state.catalog.error}{' '}
          <button type="button" className="textButton" onClick={state.catalog.reload}>
            Retry
          </button>
        </p>
      )}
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
  const { view, catalog, draft, action } = state;

  if (!view) return null;

  return (
    <Composer
      view={view}
      name={name}
      draft={draft.draft}
      setDraft={draft.setDraft}
      pending={action.pending}
      send={state.send}
      models={withCurrentModel(view.available_models ?? catalog.models, view.model)}
      levels={view.thinking_levels ?? catalog.levels}
      setModel={state.setModel}
      setThinking={state.setThinking}
      stop={state.stop}
      abort={state.abort}
    />
  );
}

function ArchivedConversationControls({ state }: { state: ReturnType<typeof useConversation> }) {
  return (
    <div className="feedback warning">
      <p role="status">This agent is archived. Conversation history is read-only.</p>
      {state.view && activeStatus(state.view.status) && (
        <button
          className="button outline small"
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
    <div className="conversationLoading">
      <Feedback error={session.error} />
      {session.error ? (
        <button className="button outline" type="button" onClick={() => void session.refresh()}>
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
  onMetadata,
}: {
  id: string;
  name?: string;
  readOnly?: boolean;
  onMetadata: (metadata: SessionRecord) => void;
}) {
  const state = useConversation(id, onMetadata);
  const { session, view, action } = state;

  if (!view) return <ConversationLoading session={session} />;

  return (
    <>
      {session.connection !== 'live' && (
        <p id="connection-status" role="status" className="connectionStatus">
          {session.connection === 'connecting'
            ? 'Connecting to live updates…'
            : 'Connection lost. Attempting to reconnect…'}
        </p>
      )}
      <Transcript view={view}>
        {!readOnly && <SessionNotices view={view} resume={state.resume} pending={action.pending} />}
      </Transcript>
      <ConversationFeedback state={state} />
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
