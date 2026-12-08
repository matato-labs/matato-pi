import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

// Match the transcript's Markdown dialect. Never use rendered controls, HTML attributes,
// link destinations, or code blocks as input for the speech provider.
const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize, {
    ...defaultSchema,
    strip: [...(defaultSchema.strip ?? []), 'style', 'iframe', 'template', 'svg', 'math'],
    attributes: {
      ...defaultSchema.attributes,
      '*': [...(defaultSchema.attributes?.['*'] ?? []), 'hidden', 'ariaHidden'],
    },
  });

type SpeechNode = ReturnType<typeof markdown.runSync>['children'][number];

const block = /^(?:p|div|li|blockquote|h[1-6]|tr|th|td|summary|section)$/;
// Without a directory, dotted identifiers and file names are ambiguous. Keep
// conventional names and recognizable extensions, not arbitrary member expressions.
const fileName =
  /^(?:[\p{L}\p{N}_.-]+\.(?:[cm]?[jt]sx?|py|rs|go|java|cpp|hpp|[ch]|rb|php|swift|kt|sh|ps1|sql|css|scss|html?|json[cl]?|ya?ml|toml|ini|env|conf|lock|xml|mdx?|txt|rst|csv|tsv|pdf|docx?|xlsx?|pptx?|svg|png|jpe?g|gif|webp|mp[34]|wav|zip|gz|tar)|\.[\w.-]+|README|LICENSE|Makefile|Dockerfile|Procfile)$/iu;
const filePath =
  /^(?:(?:[a-z]:)?[\\/]|(?:~|\.{1,2})[\\/]|[\p{L}\p{N}_.-]+[\\/])(?:[\p{L}\p{N}_.-]+[\\/])*[\p{L}\p{N}_.-]+[\\/]?$/iu;
const commandLine =
  /^\s*(?:\$\s|PS [^>]+>\s|(?:npm|npx|pnpm|yarn|bun|git|sudo|curl|wget|docker|kubectl|pip|python3?|node|bash|sh|cd|ls|cat|echo|chmod|mkdir|rm|mv|cp)\s+\S)/;

function inlineFile(children: Array<SpeechNode>): string {
  const name = children.map((child) => (child.type === 'text' ? child.value : '')).join('');
  return fileName.test(name) || filePath.test(name) ? name : '';
}

function excluded(node: Extract<SpeechNode, { type: 'element' }>) {
  return (
    node.tagName === 'pre' ||
    node.properties.hidden ||
    String(node.properties.ariaHidden) === 'true'
  );
}

function readNode(node: SpeechNode): string {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element') return '';

  if (excluded(node)) return '';
  const { tagName, children } = node;
  if (['br', 'hr'].includes(tagName)) return '\n';
  if (tagName === 'code') return inlineFile(children);

  const text = children.map(readNode).join('');
  return block.test(tagName) ? `\n${text}\n` : text;
}

/** Extract speakable prose and inline file names without changing the displayed reply. */
export function speakableText(source: string): string {
  const tree = markdown.runSync(markdown.parse(source));
  const text = tree.children
    .map(readNode)
    .join('')
    .split('\n')
    .filter((line) => !commandLine.test(line))
    .join(' ')
    .replace(/\s+/gu, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : '';
}
