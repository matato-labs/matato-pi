import { createContext, useContext, useRef, useState, type ComponentPropsWithoutRef } from 'react';

import Markdown, { type ExtraProps } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';

import { webLink } from '../../shared/browser.ts';

import { copyText } from './common.tsx';
import { Action } from './actions.tsx';
import { MermaidDiagram } from './mermaidDiagram.tsx';

function MarkdownPre({ node, children, ...props }: ComponentPropsWithoutRef<'pre'> & ExtraProps) {
  const code = node?.children[0];
  const fallback = <CodeBlock {...props}>{children}</CodeBlock>;

  if (
    code?.type !== 'element' ||
    code.tagName !== 'code' ||
    !Array.isArray(code.properties.className) ||
    !code.properties.className.includes('language-mermaid')
  )
    return fallback;

  const source = code.children
    .filter((child) => child.type === 'text')
    .map((child) => child.value)
    .join('');

  return <MermaidDiagram source={source}>{fallback}</MermaidDiagram>;
}

function CodeBlock({ children, ...props }: ComponentPropsWithoutRef<'pre'>) {
  const ref = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState('');

  return (
    <div className="relative">
      <div className="absolute top-1 right-1">
        <Action
          label="Copy code"
          icon={status === 'Copied' ? Check : Copy}
          iconOnly
          onClick={() => {
            copyText(ref.current?.textContent ?? '')
              .then(() => setStatus('Copied'))
              .catch(() => setStatus('Copy failed'));
          }}
        />
      </div>
      <pre {...props} ref={ref}>
        {children}
      </pre>
      <span className="sr-only" role="status">
        {status}
      </span>
    </div>
  );
}

export const ChatLinkContext = createContext<((url: string) => void) | undefined>(undefined);

function MarkdownLink({ href, children }: ComponentPropsWithoutRef<'a'>) {
  const openLink = useContext(ChatLinkContext);

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        if (
          !openLink ||
          event.defaultPrevented ||
          event.button !== 0 ||
          (['Alt', 'Control', 'Meta', 'Shift'] as const).some((key) => event.getModifierState(key))
        )
          return;
        const url = webLink(href ?? '');
        if (!url) return;
        event.preventDefault();
        openLink(url.href);
      }}
    >
      {children}
    </a>
  );
}

export function RichText({ text }: { text: string }) {
  return (
    <div className="max-w-full [&>:first-child]:mt-0 [&>:last-child]:mb-0 [&_p]:my-3 [&_ul]:my-3 [&_ol]:my-3 [&_pre]:my-3 [&_blockquote]:my-3 [&_table]:my-3 [&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-[650] [&_h1]:leading-[1.35] [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-[650] [&_h2]:leading-[1.35] [&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-[650] [&_h3]:leading-[1.35] [&_h4]:mt-5 [&_h4]:mb-2 [&_h4]:text-base [&_h4]:font-[650] [&_h4]:leading-[1.35] [&_ul]:list-disc [&_ul]:pl-[1.4rem] [&_ol]:list-decimal [&_ol]:pl-[1.4rem] [&_li+li]:mt-1 [&_:not(pre)>code]:rounded-[0.3rem] [&_:not(pre)>code]:bg-base-200 [&_:not(pre)>code]:px-[0.3rem] [&_:not(pre)>code]:py-[0.1rem] [&_:not(pre)>code]:text-[0.85em] [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-base-200 [&_pre]:px-3 [&_pre]:pt-14 [&_pre]:pb-3 [&_pre]:text-xs [&_pre]:leading-[1.65] [&_code]:text-base-content [&_a]:text-secondary [&_a]:underline [&_a]:underline-offset-[0.15em] [&_blockquote]:rounded-lg [&_blockquote]:bg-base-200 [&_blockquote]:px-3 [&_blockquote]:py-[0.6rem] [&_blockquote]:text-muted [&_table]:block [&_table]:max-w-full [&_table]:border-collapse [&_table]:overflow-x-auto [&_tr:nth-child(even)]:bg-base-content/5 [&_th]:bg-base-content/5 [&_th]:px-2 [&_th]:py-[0.35rem] [&_th]:text-left [&_td]:px-2 [&_td]:py-[0.35rem] [&_td]:text-left">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, rehypeSanitize]}
        components={{
          pre: MarkdownPre,
          a: MarkdownLink,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
