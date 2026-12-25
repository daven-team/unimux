/** An answer of the agent in plain words, for a quote of it: what the user reads in the chat, without the signs of Markdown. */
import { renderMarkdown } from '../components/MarkdownPreview';
import { chatMarkdown } from './markdownMedia';

const BLOCKS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'DETAILS', 'SUMMARY']);

/** The line breaks in the source are spaces on the screen. */
function wordsOf(node: Node): string {
  if (node instanceof HTMLInputElement) return node.checked ? '[x] ' : '[ ] ';
  if (node.nodeName === 'BR') return '\n';
  return node.hasChildNodes() ? [...node.childNodes].map(wordsOf).join('') : (node.textContent ?? '').replace(/\s+/g, ' ');
}

/** Words that begin with ">" are no quote in the quote. */
const unquoted = (text: string): string => text.replace(/^>/gm, ' >');

const wordsIn = (nodes: readonly Node[]): string => unquoted(nodes.map(wordsOf).join('').replace(/ *\n */g, '\n').replace(/ {2,}/g, ' ').trim());

function listText(list: Element): string {
  const first = list instanceof HTMLOListElement ? list.start : null;
  return [...list.children].map((item, i) => {
    const sign = first === null ? '•' : `${first + i}.`;
    return `${sign} ${textIn(item, '\n').replace(/\n/g, `\n${' '.repeat(sign.length + 1)}`)}`;
  }).join('\n');
}

function blockText(block: Element): string {
  switch (block.tagName) {
    case 'UL':
    case 'OL': return listText(block);
    case 'PRE': return unquoted((block.textContent ?? '').replace(/\n$/, ''));
    case 'BLOCKQUOTE': return textIn(block, '\n\n').replace(/^/gm, '> ');
    case 'TABLE': return [...block.querySelectorAll('tr')].map((row) => [...row.children].map((cell) => wordsIn([cell])).join(' | ')).join('\n');
    default: return textIn(block, '\n\n');
  }
}

/** The blocks in `parent`, and the words between them, with `gap` between two. */
function textIn(parent: Node, gap: string): string {
  const texts: string[] = [];
  let line: Node[] = [];
  const endLine = (): void => {
    texts.push(wordsIn(line));
    line = [];
  };
  for (const node of parent.childNodes) {
    if (!BLOCKS.has(node.nodeName)) {
      line.push(node);
      continue;
    }
    endLine();
    texts.push(blockText(node as Element));
  }
  endLine();
  return texts.filter(Boolean).join(gap);
}

export function plainAnswer(markdown: string): string {
  const drawn = document.createElement('template');
  // Of a picture that is still to come only the name is drawn.
  drawn.innerHTML = renderMarkdown(markdown, undefined, undefined, undefined, chatMarkdown({ threadId: '', media: [], isPending: true, tr: String }));
  return textIn(drawn.content, '\n\n');
}
