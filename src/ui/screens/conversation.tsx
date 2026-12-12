import { memo } from 'react';

import { RotateCw, Square } from 'lucide-react';

import { api } from '../api.ts';
import { type Agent, type SessionRecord, type SessionView } from '../apiTypes.ts';

import { ChatErrorProvider } from '../components/chatError.tsx';
import { Action } from '../components/actions.tsx';
import type { LiveVoice } from '../components/composerVoice.tsx';

import { AgentDialog, Composer } from '../components/composer.tsx';

import { Feedback, Loading } from '../components/common.tsx';

import { activeStatus, Transcript, type TranscriptHistory } from '../components/transcript.tsx';

import { useConversation } from '../hooks/useConversation.ts';
import { useLiveVoice } from '../hooks/useLiveVoice.ts';

import { useReadAnswers } from '../hooks/useReadAnswers.ts';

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

const ConversationTranscript = memo(function ConversationTranscript({
  view,
  readOnly,
  visible,
  speechEnabled,
  ...transcriptProps
}: {
  view: SessionView;
  avatarRef?: string | null;
  readOnly: boolean;
  visible: boolean;
  speechEnabled: boolean;
} & TranscriptHistory) {
  return (
    <Transcript view={view} visible={visible} speechEnabled={speechEnabled} {...transcriptProps}>
      {!readOnly && <SessionNotices view={view} />}
    </Transcript>
  );
});

function ConversationComposer({
  state,
  name,
  bots,
  visible,
  liveVoice,
}: {
  visible: boolean;
  liveVoice?: LiveVoice;
  state: ReturnType<typeof useConversation>;
  name?: string;
  bots?: Array<Agent>;
}) {
  const { view, draft, action } = state;

  if (!view) return null;

  return (
    <Composer
      view={view}
      name={name}
      bots={bots}
      attachments={state.attachments}
      draft={draft.draft}
      setDraft={draft.setDraft}
      appendTranscript={draft.appendTranscript}
      visible={visible}
      liveVoice={liveVoice}
      pending={action.pending}
      send={state.send}
      stop={state.stop}
      abort={state.abort}
      removeQueued={state.removeQueued}
    />
  );
}

function ArchivedConversationControls({ state }: { state: ReturnType<typeof useConversation> }) {
  return (
    <div className="my-3 rounded-lg bg-warning/5 px-4 py-3 text-warning [overflow-wrap:anywhere]">
      <p role="status">This bot is archived. Conversation history is read-only.</p>
      {state.view && activeStatus(state.view.status) && (
        <Action label="Stop" icon={Square} aria-busy={state.action.pending} onClick={state.stop} />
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
        <Action
          label="Retry"
          icon={RotateCw}
          appearance="primary"
          onClick={() => void session.refresh()}
        />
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
interface ConversationProps {
  id: string;
  avatarRef?: string | null;
  name?: string;
  bots?: Array<Agent>;
  readOnly?: boolean;
  visible?: boolean;
  onRead?: () => void;
  onMetadata: (metadata: SessionRecord) => void;
}

export function Conversation(props: ConversationProps) {
  return (
    <ChatErrorProvider key={props.id} visible={props.visible}>
      <ConversationContent {...props} />
    </ChatErrorProvider>
  );
}

function ConnectionNotice({
  connection,
}: {
  connection: ReturnType<typeof useConversation>['session']['connection'];
}) {
  if (connection === 'live') return null;
  return (
    <p
      id="connection-status"
      role="status"
      className="bg-base-200 px-6 py-[0.45rem] text-xs text-warning"
    >
      {connection === 'connecting'
        ? 'Connecting to live updates…'
        : 'Connection lost. Attempting to reconnect…'}
    </p>
  );
}

function ConversationContent({
  id,
  avatarRef,
  name,
  bots,
  readOnly = false,
  visible = true,
  onRead,
  onMetadata,
}: ConversationProps) {
  const state = useConversation(id, onMetadata, readOnly);
  const { session, view, action } = state;
  const supported = !window.desktop;
  const live = session.connection === 'live';
  const voice = useLiveVoice(id, session.snapshot?.view, live, visible && !readOnly);
  useReadAnswers(id, session.snapshot?.metadata?.unread_turn_ids, visible && !!view, onRead);

  if (!view) return <ConversationLoading session={session} />;

  return (
    <>
      <ConnectionNotice connection={session.connection} />
      <ConversationTranscript
        avatarRef={avatarRef}
        view={view}
        speechEnabled={voice.state.phase === 'off'}
        readOnly={readOnly}
        visible={visible}
        start={session.snapshot?.history?.start ?? 0}
        loadOlder={session.loadOlder}
        loadingOlder={session.loadingOlder}
        historyError={session.historyError}
      />
      {action.notice && <Feedback notice={action.notice} />}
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
        <ConversationComposer
          state={state}
          name={name}
          bots={bots}
          visible={visible}
          liveVoice={supported ? { ...voice, live } : undefined}
        />
      )}
    </>
  );
}
