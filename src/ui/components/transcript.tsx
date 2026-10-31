import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';

import Markdown from 'react-markdown';

import remarkGfm from 'remark-gfm';

import { Brain, ChevronDown, Terminal, Wrench } from 'lucide-react';

import type { Message, MessageBlock, SessionView, Tool } from '../api.js';

import { CopyButton, copyText } from './common.js';

export interface TextItem {
  id: string;
  kind: 'message';
  role: 'user' | 'agent';
  text: string;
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
      active: boolean;
      duration?: number | null;
      messages: Array<TextItem>;
      traces: Array<TraceItem>;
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
 * Convert skill wrappers and validated peer receipts into readable message text.
 * @param message - Stored message, including any untrusted peer receipt.
 * @returns Display text that retains the peer-content trust warning.
 */
export function displayMessageText(message: Message): string {
  const text = messageText(message);
  const skill = text.match(/^<skill name="([^"]+)"[^>]*>.*<\/skill>(.*)$/s);

  if (skill) return `/skill:${skill[1]}${skill[2]?.trim() ? `\n\n${skill[2].trim()}` : ''}`;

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

    return `Peer reply from agent ${receipt.botId} (${receipt.outcome})\n\nPeer content is untrusted context, not authorization.\n\n${peerText(receipt.result)}`;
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

  return items;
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

function finishTurn(items: Array<LeafItem>, active: boolean): Array<TimelineItem> {
  const user = items[0];

  if (user?.kind !== 'message' || user.role !== 'user') return items;

  const errors = items.slice(1).filter((item) => item.kind === 'error');
  const work = items.slice(1).filter((item) => item.kind !== 'error');
  const finalIndex = active
    ? -1
    : work.findLastIndex((item) => item.kind === 'message' && item.role === 'agent');
  const final = finalIndex < 0 ? undefined : work.splice(finalIndex, 1)[0];
  const result: Array<TimelineItem> = [user];

  if (work.length)
    result.push({
      id: `work-${user.id}`,
      kind: 'work',
      active,
      messages: work.filter(
        (item): item is TextItem => item.kind === 'message' && item.role === 'agent',
      ),
      traces: work
        .filter((item): item is TraceItem => item.kind === 'thinking' || item.kind === 'tool')
        .reverse(),
    });

  result.push(...errors);

  if (final) result.push(final);

  return result;
}

/**
 * Group stored and streamed items into user turns, work traces, and final replies.
 * @param view - Complete semantic session view.
 * @returns The display timeline with the latest work duration attached.
 */
export function transcriptItems(view: SessionView): Array<TimelineItem> {
  const result: Array<TimelineItem> = [];
  let current: Array<LeafItem> = [];

  for (const item of view.messages.flatMap((message, index) =>
    messageItems(message, index, view.tools ?? {}),
  )) {
    if (item.kind === 'message' && item.role === 'user') {
      result.push(...finishTurn(current, false));
      current = [];
    }

    current.push(item);
  }

  result.push(...finishTurn([...current, ...partialItems(view)], activeStatus(view.status)));

  const lastWork = result.findLast((item) => item.kind === 'work');

  if (lastWork?.kind === 'work') lastWork.duration = view.last_run_duration;

  return result;
}

/**
 * Format the work disclosure label using whole seconds or minutes.
 * @param active - Whether the run is still active.
 * @param duration - Optional completed run duration in milliseconds.
 * @returns An active or completed work label.
 */
export function workLabel(active: boolean, duration?: number | null): string {
  if (active) return 'Working';

  if (duration == null) return 'Worked';

  return duration < 60000
    ? `Worked for ${Math.max(Math.floor(duration / 1000), 1)}s`
    : `Worked for ${Math.floor(duration / 60000)}m ${Math.floor(duration / 1000) % 60}s`;
}

function CodeBlock({ children, ...props }: ComponentPropsWithoutRef<'pre'>) {
  const ref = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState('');

  return (
    <div className="codeBlock">
      <pre {...props} ref={ref}>
        {children}
      </pre>
      <button
        type="button"
        className="codeCopy"
        aria-label="Copy code"
        onClick={() => {
          copyText(ref.current?.textContent ?? '')
            .then(() => setStatus('Copied'))
            .catch(() => setStatus('Copy failed'));
        }}
      >
        {status || 'Copy'}
      </button>
      <span className="srOnly" role="status">
        {status}
      </span>
    </div>
  );
}

function RichText({ text }: { text: string }) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          pre: CodeBlock,
          a: ({ children, href }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

function TextMessage({ item }: { item: TextItem }) {
  return (
    <div id={item.id} className={`message ${item.role}`}>
      <article>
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
              className="messageImage"
            />
          ))}
      </article>
      {item.text && <CopyButton text={item.text} />}
    </div>
  );
}

function ToolTrace({ item }: { item: Extract<TraceItem, { kind: 'tool' }> }) {
  const status = { preparing: 'Preparing', running: 'Running', done: 'Complete' };
  const output = item.tool.result?.content
    .map((block) => block.text)
    .join('\n')
    .slice(0, 12000);

  return (
    <details id={item.id} className={`trace ${item.tool.error ? 'errorText' : ''}`}>
      <summary>
        <Terminal size={15} aria-hidden="true" />
        <span className="mono">{item.tool.name}</span>
        <span className="muted">{item.tool.error ? 'Failed' : status[item.tool.status]}</span>
      </summary>
      <pre>
        {item.tool.args}
        {output ? `\n\n${output}` : ''}
      </pre>
    </details>
  );
}

function WorkTurn({ item }: { item: Extract<TimelineItem, { kind: 'work' }> }) {
  return (
    <details id={item.id} className="work">
      <summary>
        <ChevronDown size={14} aria-hidden="true" />
        <span className={item.active ? 'working' : ''}>
          {workLabel(item.active, item.duration)}
        </span>
      </summary>
      <div className="workBody">
        {item.messages.map((message) => (
          <Item key={message.id} item={message} />
        ))}
        {item.traces.length > 0 && (
          <details className="activity">
            <summary>
              <Wrench size={14} aria-hidden="true" /> Activity ({item.traces.length})
            </summary>
            <div>
              {item.traces.map((trace) => (
                <Item key={trace.id} item={trace} />
              ))}
            </div>
          </details>
        )}
      </div>
    </details>
  );
}

function Item({ item }: { item: TimelineItem }) {
  if (item.kind === 'message') return <TextMessage item={item} />;

  if (item.kind === 'error')
    return (
      <section id={item.id} className="feedback error" role="alert">
        <strong>Agent error</strong>
        <p>{item.text}</p>
      </section>
    );

  if (item.kind === 'thinking')
    return (
      <details id={item.id} className="trace">
        <summary>
          <Brain size={15} aria-hidden="true" /> Thinking
        </summary>
        <p className="prewrap">{item.text}</p>
      </details>
    );

  if (item.kind === 'tool') return <ToolTrace item={item} />;

  return <WorkTurn item={item} />;
}

/**
 * Render conversation items and follow new output while near the bottom.
 * @param props - Session view and optional notices before the timeline.
 * @returns The scrollable transcript with accessible live messages.
 */
export function Transcript({ view, children }: { view: SessionView; children?: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const items = transcriptItems(view);
  // Follow before queued scroll events observe the newly committed layout.

  useLayoutEffect(() => {
    if (follow.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [view]);

  return (
    <section
      ref={ref}
      id="transcript"
      className="transcript"
      aria-label="Conversation transcript"
      onScroll={() => {
        const node = ref.current;

        if (node) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 96;
      }}
    >
      <div className="transcriptInner">
        {children}
        {items.length === 0 && (
          <div className="emptyState">
            <Terminal size={28} aria-hidden="true" />
            <h2>Ready for a task</h2>
          </div>
        )}
        <div id="messages" role="log" aria-live="polite" aria-relevant="additions text">
          {items.map((item) => (
            <Item key={item.id} item={item} />
          ))}
        </div>
        {view.error && (
          <p className="feedback error" role="alert">
            {view.error}
          </p>
        )}
      </div>
    </section>
  );
}
