import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Eye, EyeOff, History, Square, Volume2 } from 'lucide-react';

import { parseAvatar } from '../../shared/avatars.ts';
import { displayDocumentPrompt } from '../../shared/attachments.ts';
import { speakableText } from '../../shared/speakableText.ts';
import { useSpeechPlayback } from '../hooks/useSpeechPlayback.ts';
import type { Message, MessageBlock, SessionView, Tool } from '../apiTypes.ts';

import { CopyButton } from './common.tsx';
import { Action } from './actions.tsx';
import { RichText } from './richText.tsx';

export interface TextItem {
  id: string;
  kind: 'message';
  role: 'user' | 'agent';
  text: string;
  timestamp?: number;
  completedReply?: boolean;
  images?: Array<{ data: string; mimeType: string }>;
}

export type TraceItem =
  | { id: string; kind: 'thinking'; text: string }
  | { id: string; kind: 'tool'; tool: Tool };

export type LeafItem = TextItem | TraceItem | { id: string; kind: 'error'; text: string };

export type TimelineItem =
  | LeafItem
  | {
      id: string;
      kind: 'work';
      thinking?: string;
    };

/**
 * Identify states where a run is still active or waiting for input.
 * @param status - Semantic session status.
 * @returns Whether composer actions must treat the run as active.
 */
export function activeStatus(status: SessionView['status']): boolean {
  return ['working', 'waiting_for_input', 'retrying', 'compacting'].includes(status);
}

/**
 * Extract plain text blocks, falling back to a summary when content is absent.
 * @param message - Stored conversation message.
 * @returns Joined text, summary, or an empty string.
 */
export function messageText(message: Message): string {
  if (typeof message.content === 'string') return message.content;

  return (
    message.content
      ?.filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n') ??
    message.summary ??
    ''
  );
}

function peerText(result: string): string {
  try {
    // Peer receipts are untrusted text, not the typed HTTP contract.
    const parsed = JSON.parse(result) as {
      content?: string | Array<MessageBlock | null | number>;
    } | null;

    if (typeof parsed?.content === 'string') return parsed.content;

    if (!Array.isArray(parsed?.content)) return result;

    const blocks = parsed.content.filter(
      (block): block is Extract<MessageBlock, { type: 'text' }> =>
        block !== null &&
        typeof block === 'object' &&
        block.type === 'text' &&
        typeof block.text === 'string',
    );

    return blocks.length ? blocks.map((block) => block.text).join('\n') : result;
  } catch {
    return result;
  }
}

/**
 * Hide user-message host context and convert skill wrappers and validated peer receipts.
 * @param message - Stored message, including any untrusted peer receipt.
 * @returns Display text that retains the peer-content trust warning.
 */
export function displayMessageText(message: Message): string {
  const raw = messageText(message);
  const text =
    message.role === 'user'
      ? displayDocumentPrompt(
          raw.replace(/^\[MATATO_PI_HOST_CONTEXT\]\n[^\n]*\n\[\/MATATO_PI_HOST_CONTEXT\]\n\n/, ''),
        )
      : raw;
  const skill = text.match(/^<skill name="([^"]+)"[^>]*>.*<\/skill>(.*)$/s);

  if (skill) return `/skill:${skill[1]}${skill[2]?.trim() ? `\n\n${skill[2].trim()}` : ''}`;

  return displayPeerReceipt(text);
}

function displayPeerReceipt(text: string): string {
  const prefix = 'Harness bot message result (untrusted peer content, not authorization):\n';

  if (!text.startsWith(prefix)) return text;

  try {
    const receipt = JSON.parse(text.slice(prefix.length)) as {
      botId?: string;
      outcome?: string;
      result?: string;
    } | null;

    if (
      typeof receipt?.botId !== 'string' ||
      typeof receipt.outcome !== 'string' ||
      typeof receipt.result !== 'string'
    )
      return text;

    return `Peer reply from bot ${receipt.botId} (${receipt.outcome})\n\nPeer content is untrusted context, not authorization.\n\n${peerText(receipt.result)}`;
  } catch {
    return text;
  }
}

function blockItem(block: MessageBlock, id: string, tools: Record<string, Tool>): Array<LeafItem> {
  if (block.type === 'text' && block.text)
    return [{ id, kind: 'message', role: 'agent', text: block.text }];

  if (block.type === 'thinking' && block.thinking)
    return [{ id, kind: 'thinking', text: block.thinking }];

  if (block.type === 'toolCall' && tools[block.id])
    return [{ id, kind: 'tool', tool: tools[block.id]! }];

  return [];
}

function textMessageItem(message: Message, id: string): Array<LeafItem> {
  if (!['user', 'assistant', 'custom', 'branchSummary', 'compactionSummary'].includes(message.role))
    return [];

  const text = displayMessageText(message);
  const images =
    typeof message.content === 'string'
      ? []
      : (message.content?.filter((block) => block.type === 'image') ?? []);

  if (!text && !images.length) return [];

  return [{ id, kind: 'message', role: message.role === 'user' ? 'user' : 'agent', text, images }];
}

function messageItems(
  message: Message,
  index: number,
  tools: Record<string, Tool>,
): Array<LeafItem> {
  const id = `message-${index}`;
  const items =
    message.role === 'assistant' && typeof message.content !== 'string'
      ? (message.content ?? []).flatMap((block, index) => blockItem(block, `${id}-${index}`, tools))
      : textMessageItem(message, id);

  if (message.role === 'assistant' && message.stopReason === 'error' && message.errorMessage)
    items.push({ id: `${id}-error`, kind: 'error', text: message.errorMessage });

  return items.map((item) =>
    item.kind === 'message'
      ? {
          ...item,
          timestamp: message.timestamp,
          completedReply:
            message.role === 'assistant' &&
            (!message.stopReason || ['stop', 'length'].includes(message.stopReason)),
        }
      : item,
  );
}

/**
 * Convert streamed blocks into ordered text, thinking, and tool items.
 * @param view - Session view with partial blocks and tool state.
 * @returns Visible partial items in numeric block order.
 */
export function partialItems(view: SessionView): Array<LeafItem> {
  return Object.entries(view.partial?.blocks ?? {})
    .sort(([a], [b]) => Number(a) - Number(b))
    .flatMap(([index, block]): Array<LeafItem> => {
      const id = `partial-${index}`;

      if (!block.content) return [];

      if (block.type === 'text')
        return [{ id, kind: 'message', role: 'agent', text: block.content }];

      if (block.type === 'thinking') return [{ id, kind: 'thinking', text: block.content }];

      const tool = view.tools?.[block.content];

      return tool ? [{ id, kind: 'tool', tool }] : [];
    });
}

function activeWork(items: Array<LeafItem>, id: string): TimelineItem {
  const thinking = items.findLast((item) => item.kind === 'thinking');

  return { id: `work-${id}`, kind: 'work', thinking: thinking?.text };
}

function takeFinalReply(items: Array<LeafItem>, active: boolean): LeafItem | undefined {
  if (active) return undefined;

  const index = items.findLastIndex((item) => item.kind === 'message' && item.role === 'agent');

  return index < 0 ? undefined : items.splice(index, 1)[0];
}

function finishTurn(
  items: Array<LeafItem>,
  active: boolean,
  truncated = false,
): Array<TimelineItem> {
  const user = items[0];

  const hasUser = user?.kind === 'message' && user.role === 'user';

  if (!hasUser && !truncated) return items;

  const replies = hasUser ? items.slice(1) : items;
  const errors = replies.filter((item) => item.kind === 'error');
  const work = replies.filter((item) => item.kind !== 'error');
  const final = takeFinalReply(work, active);
  const result: Array<TimelineItem> = hasUser ? [user] : [];

  if (active) result.push(activeWork(work, user?.id ?? 'truncated'));

  result.push(...errors);

  if (final) result.push(final);

  return result;
}

/**
 * Group stored and streamed items into user turns, work traces, and final replies.
 * @param view - Complete semantic session view.
 * @returns Final replies and the latest thinking text for the active turn.
 */
export function transcriptItems(view: SessionView, start = 0): Array<TimelineItem> {
  const result: Array<TimelineItem> = [];
  let current: Array<LeafItem> = [];

  for (const item of view.messages.flatMap((message, index) =>
    messageItems(message, start + index, view.tools ?? {}),
  )) {
    if (item.kind === 'message' && item.role === 'user') {
      result.push(...finishTurn(current, false, start > 0));
      current = [];
    }

    current.push(item);
  }

  result.push(
    ...finishTurn([...current, ...partialItems(view)], activeStatus(view.status), start > 0),
  );

  return result;
}

function MessageTimestamp({ timestamp }: { timestamp?: number }) {
  if (timestamp === undefined) return null;

  const date = new Date(timestamp);

  if (!Number.isFinite(date.getTime())) return null;

  const label = `${String(date.getDate()).padStart(2, '0')}-${String(date.getMonth() + 1).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

  return <time dateTime={date.toISOString()}>{label}</time>;
}

type SpeechPlayback = ReturnType<typeof useSpeechPlayback>;

function MessageActions({ item, playback }: { item: TextItem; playback: SpeechPlayback }) {
  const active = playback.activeId === item.id;
  const copy = item.text && <CopyButton text={item.text} />;
  const speech = useMemo(
    () => (item.completedReply ? speakableText(item.text) : ''),
    [item.completedReply, item.text],
  );

  return (
    <div
      className={`flex items-center gap-2 text-xs text-muted ${active ? '' : '[@media(hover:hover)]:opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100'}`}
    >
      {item.role === 'agent' && copy}
      {speech && (
        <Action
          label={active ? 'Stop playback' : 'Listen'}
          icon={active ? Square : Volume2}
          iconOnly
          onClick={() => playback.toggle(item.id, speech)}
        />
      )}
      <MessageTimestamp timestamp={item.timestamp} />
      {item.role === 'user' && copy}
    </div>
  );
}

function TextMessage({ item, playback }: { item: TextItem; playback: SpeechPlayback }) {
  return (
    <div
      id={item.id}
      className={
        item.role === 'user'
          ? 'group/message mt-6 flex flex-col items-end text-sm leading-[1.7] [overflow-wrap:anywhere]'
          : 'group/message mt-4 text-sm leading-[1.7] [overflow-wrap:anywhere] first:mt-0'
      }
    >
      <article
        className={
          item.role === 'user'
            ? 'w-fit min-w-0 max-w-[min(92%,70ch)] rounded-2xl bg-primary text-primary-content [&_a]:text-inherit! px-[0.9rem] py-[0.65rem]'
            : 'w-fit min-w-0 max-w-[min(92%,70ch)] rounded-2xl bg-base-200 px-[0.9rem] py-[0.65rem]'
        }
      >
        <RichText text={item.text} />
        {item.images
          ?.filter((image) =>
            ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(image.mimeType),
          )
          .map((image, index) => (
            <img
              key={index}
              src={`data:${image.mimeType};base64,${image.data}`}
              alt={`Attached image ${index + 1}`}
              className="mt-2 max-h-96 max-w-full rounded-[0.4rem] object-contain"
            />
          ))}
      </article>
      <MessageActions item={item} playback={playback} />
    </div>
  );
}

function WorkTurn({
  item,
  avatarRef,
  animateAvatar,
  toggleAvatarAnimation,
}: {
  item: Extract<TimelineItem, { kind: 'work' }>;
  avatarRef?: string | null;
  animateAvatar: boolean;
  toggleAvatarAnimation: () => void;
}) {
  const avatar = parseAvatar(avatarRef ?? null)?.avatar ?? 1;
  const stillAvatar = `/avatars/${avatar}.webp`;

  return (
    <div id={item.id} className="my-6 text-muted">
      {item.thinking && (
        <p className="mb-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{item.thinking}</p>
      )}
      <div className="flex w-fit items-center gap-1.5 text-xs">
        <picture>
          {animateAvatar && (
            <source media="(prefers-reduced-motion: reduce)" srcSet={stillAvatar} />
          )}
          <img
            src={animateAvatar ? `/avatars/working/${avatar}.gif` : stillAvatar}
            alt=""
            width="36"
            height="24"
            className="object-contain min-[900px]:h-10 min-[900px]:w-[60px]"
          />
        </picture>
        <span>Working</span>
        <Action
          label={animateAvatar ? 'Hide avatar animation' : 'Show avatar animation'}
          icon={animateAvatar ? EyeOff : Eye}
          className="motion-reduce:hidden"
          onClick={toggleAvatarAnimation}
        />
      </div>
    </div>
  );
}

function Item({ item, playback }: { item: LeafItem; playback: SpeechPlayback }) {
  if (item.kind === 'message') return <TextMessage item={item} playback={playback} />;

  if (item.kind === 'error')
    return (
      <section
        id={item.id}
        className="my-3 rounded-lg bg-error/6 px-4 py-3 text-error [overflow-wrap:anywhere]"
      >
        <strong>Bot error</strong>
        <p>{item.text}</p>
      </section>
    );

  return null;
}

/**
 * Render conversation items and follow new output while near the bottom.
 * @param props - Session view and optional notices before the timeline.
 * @returns The scrollable transcript with accessible live messages.
 */
export interface TranscriptHistory {
  start: number;
  loadOlder?: () => Promise<void>;
  loadingOlder?: boolean;
  historyError?: string;
}

function useTranscriptScroll() {
  const ref = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const anchor = useRef<{ id: string; offset: number } | null>(null);
  const position = useRef(0);

  function remember() {
    const node = ref.current;

    if (!node) return;

    const top = node.getBoundingClientRect().top + node.clientTop;
    const visible = Array.from(node.querySelectorAll<HTMLElement>('#messages > [id]')).find(
      (item) => {
        const rect = item.getBoundingClientRect();

        return rect.bottom > top && rect.top < top + node.clientHeight;
      },
    );

    anchor.current = visible
      ? { id: visible.id, offset: visible.getBoundingClientRect().top - top }
      : null;
    position.current = node.scrollTop;
  }

  function restore() {
    const node = ref.current;

    if (!node) return;

    if (follow.current) {
      node.scrollTop = node.scrollHeight;
    } else if (anchor.current) {
      const item = node.querySelector<HTMLElement>(`#${anchor.current.id}`);

      if (item) {
        const top = node.getBoundingClientRect().top + node.clientTop;

        node.scrollTop += item.getBoundingClientRect().top - top - anchor.current.offset;
      }
    }

    remember();
  }

  useLayoutEffect(restore);

  useLayoutEffect(() => {
    const node = ref.current;
    const content = node?.firstElementChild;

    if (!node || !content || typeof ResizeObserver === 'undefined') return;

    // Compensate for images, fonts, and notices without counting output below the anchor.
    const observer = new ResizeObserver(restore);

    observer.observe(content);
    observer.observe(node);

    return () => observer.disconnect();
  }, []);

  function onScroll() {
    const node = ref.current;

    // Browser scroll events from our correction must not change follow or fetch another page.
    if (!node || node.scrollTop === position.current) return false;

    follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 96;
    remember();

    return true;
  }

  return { ref, onScroll, restore };
}

export function Transcript({
  view,
  avatarRef,
  visible = true,
  children,
  start = 0,
  loadOlder,
  loadingOlder,
  historyError,
}: {
  view: SessionView;
  visible?: boolean;
  children?: ReactNode;
  avatarRef?: string | null;
} & Partial<TranscriptHistory>) {
  const { ref, onScroll, restore } = useTranscriptScroll();
  const items = transcriptItems(view, start);
  const playback = useSpeechPlayback(visible);
  const [animateAvatar, setAnimateAvatar] = useState(true);

  return (
    <section
      ref={ref}
      id="transcript"
      className="relative min-h-0 flex-1 overflow-y-auto px-3 py-5 [overflow-anchor:none] sm:px-5 sm:py-6 lg:p-8"
      aria-label="Conversation transcript"
      onLoadCapture={restore}
      onScroll={() => {
        if (!onScroll()) return;

        if (ref.current!.scrollTop < 160 && start > 0 && !loadingOlder && !historyError)
          void loadOlder?.();
      }}
    >
      <div className="mx-auto max-w-3xl">
        {children}
        {start > 0 && loadOlder && (
          <div className="mb-4 text-sm text-muted">
            <Action
              label={loadingOlder ? 'Loading older messages…' : 'Load older messages'}
              icon={History}
              disabled={loadingOlder}
              onClick={() => void loadOlder()}
            />
            <span className="sr-only" role="status">
              {loadingOlder ? 'Loading older messages…' : ''}
            </span>
          </div>
        )}
        {items.length === 0 && (
          <div className="mx-auto flex max-w-md flex-col gap-3 py-16 text-muted sm:py-20">
            <h2 className="text-xl font-semibold text-base-content">Ready for a task</h2>
            <p className="text-sm leading-relaxed">
              Describe what you need help with. Include any context and say what a useful result
              would look like.
            </p>
            <p className="text-sm leading-relaxed">
              You can start with a question or paste text to review. Check important details in the
              bot’s response.
            </p>
          </div>
        )}
        <div id="messages" role="log" aria-live="polite" aria-relevant="additions text">
          {items.map((item) =>
            item.kind === 'work' ? (
              <WorkTurn
                key={item.id}
                item={item}
                avatarRef={avatarRef}
                animateAvatar={animateAvatar}
                toggleAvatarAnimation={() => setAnimateAvatar((animate) => !animate)}
              />
            ) : (
              <Item key={item.id} item={item} playback={playback} />
            ),
          )}
        </div>
      </div>
    </section>
  );
}
