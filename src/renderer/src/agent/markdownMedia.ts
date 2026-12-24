/**
 * Pictures and links to files in the Markdown of an answer. Agents write paths as they are, with backslashes and spaces, which
 * Markdown and the sanitizer would break or drop. So a Marked of its own finds both first and leaves a number in their place,
 * and only after the sanitizer the number becomes the picture or the link. Drawing never asks the network or the disk: a picture
 * is drawn when the service kept a copy of it with the message (`answer_media.rs`, which reads the text by the same rules;
 * both are tested with test/fixtures/chat-markdown-media.json).
 */
import { Marked, type Tokens } from 'marked';
import { hasOwnCard, isDrawnAtOnce, type ChatMedia } from '../../../shared/chatMedia';
import type { MessageKey } from '../../../shared/i18n';
import { externalMarkdownUrl, type MarkdownChatOptions } from '../components/MarkdownPreview';
import { fileName } from './chatText';
import { pictureBox } from './mediaLayout';
import { directUrl } from './mediaThumb';
import { REMOVED, type Removed } from './removedMedia';

/** What a message brings for its pictures. */
export interface AnswerMedia {
  threadId: string;
  media: readonly ChatMedia[];
  /** What of the thread unimux took away. */
  removed?: Removed;
  /** The message still comes: its pictures come with its end. */
  isPending: boolean;
  tr: (key: MessageKey, params?: Record<string, string>) => string;
}

type Found = { kind: 'picture'; raw: string; address: string; label: string } | { kind: 'link'; address: string };

// ---- the text ----

/** A longer span is no picture and no link (`SPAN_BYTES` of the service): a line full of open brackets would take seconds. */
const SPAN_CHARS = 4096;

/** Where the bracket ends that is open at `at`; -1 without an end. */
function endOfBrackets(text: string, at: number, open: string, close: string, hasEscapes: boolean): number {
  // Asked first, as it takes no time: a line may have thousands of open brackets.
  if (text.indexOf(close, at) < 0) return -1;
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (hasEscapes && text[i] === '\\') i++;
    else if (text[i] === open) depth++;
    else if (text[i] === close && depth-- === 0) return i;
  }
  return -1;
}

/** `[label](address "title")` at the start of `text`. Unlike Markdown it takes spaces and backslashes in the address. */
function readSpan(text: string): { raw: string; label: string; address: string } | null {
  const [line] = text.slice(0, SPAN_CHARS).split('\n', 1);
  const label = endOfBrackets(line, 1, '[', ']', true);
  if (label < 0 || line[label + 1] !== '(') return null;
  const start = label + 2;
  const pointed = /^[ \t]*<([^>]+)>[ \t]*(?:"[^)]*"|'[^)]*')?[ \t]*\)/.exec(line.slice(start));
  if (pointed) return { raw: line.slice(0, start + pointed[0].length), label: line.slice(1, label), address: pointed[1] };
  if (/^[ \t]*</.test(line.slice(start))) return null;
  const end = endOfBrackets(line, start, '(', ')', false);
  if (end < 0) return null;
  const inner = line.slice(start, end).replace(/^[ \t]+|[ \t]+$/g, '');
  const address = /^(.*?)[ \t]+("[^"]*"|'[^']*')$/.exec(inner)?.[1] ?? inner;
  return address ? { raw: line.slice(0, end + 1), label: line.slice(1, label), address } : null;
}

/** A drive, a backslash, a path from the root, a `file:` address, or a file with a line that would read as the scheme of an address. */
const isLocal = (address: string): boolean =>
  !/^\S+[ \t]+".*"$/.test(address) && (/^(?:[a-z]:[\\/]|file:|\/(?!\/))/i.test(address) || address.includes('\\') || /^[\w.-]+\.\w+:\d+(?:[:-]\d+)*$/.test(address)
  || hasSpaces(address));

/** `docs/my report.md`, which is no link for Markdown. Words in brackets that name no file stay words, and an address with a
 *  title after it (`docs/x.md (Title)`) is one for Markdown. */
const hasSpaces = (address: string): boolean =>
  /[ \t]/.test(address) && !/^\S+[ \t]+(?:\(.*\)|'.*')$/.test(address) && !/^(?:#|\/\/|[a-z][a-z\d+.-]*:)/i.test(address) && /\/|\.\w+(?:[:#?]\S*)?$/.test(address);

const PLACE = '#chat-found-';

/** What the text being parsed has; the numbers count it. */
let found: Found[] = [];
const place = (one: Found): string => `${PLACE}${found.push(one) - 1}`;

const marked = new Marked({
  gfm: true,
  extensions: [
    {
      name: 'chatPicture',
      level: 'inline',
      start: (src) => { const at = src.indexOf('!['); return at < 0 ? undefined : at; },
      tokenizer(src) {
        const span = src.startsWith('![') ? readSpan(src.slice(1)) : null;
        return span ? { type: 'chatPicture', raw: `!${span.raw}`, label: span.label, address: span.address } : undefined;
      },
      renderer: ({ raw, label, address }) => `<img src="${place({ kind: 'picture', raw, label, address })}">`,
    },
    {
      name: 'chatLink',
      level: 'inline',
      start: (src) => { const at = src.indexOf('['); return at < 0 ? undefined : at; },
      tokenizer(src) {
        const span = src.startsWith('[') ? readSpan(src) : null;
        if (!span || !isLocal(span.address)) return undefined;
        return { type: 'chatLink', raw: span.raw, address: span.address, tokens: this.lexer.inlineTokens(span.label) } as Tokens.Generic;
      },
      renderer({ address, tokens }) { return `<a href="${place({ kind: 'link', address })}">${this.parser.parseInline(tokens ?? [])}</a>`; },
    },
  ],
});

/** The pictures of a text as `[raw, address]`, for the test the service shares. */
export function pictureSpans(text: string): [string, string][] {
  found = [];
  marked.parse(text, { async: false });
  return found.flatMap((one) => (one.kind === 'picture' ? [[one.raw, one.address] as [string, string]] : []));
}

// ---- what is drawn ----

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function linkTo(name: string, data: Record<string, string>): HTMLAnchorElement {
  const link = element('a', '', name);
  link.setAttribute('href', '#');
  Object.assign(link.dataset, data);
  return link;
}

/** The name of a picture that is not drawn, and why. */
function withNote(name: string, data: Record<string, string>, note: string): HTMLElement {
  const whole = element('span', 'chat-md-missing');
  whole.append(linkTo(name, data), ' ', element('span', 'chat-md-note', note));
  return whole;
}

function drawn(media: ChatMedia, name: string, isInLink: boolean, { threadId, tr }: AnswerMedia): HTMLElement {
  // A picture in a link leads where the link leads.
  const frame = element(isInLink ? 'span' : 'button', 'chat-md-picture');
  if (frame instanceof HTMLButtonElement) {
    frame.type = 'button';
    frame.setAttribute('aria-haspopup', 'dialog');
    frame.setAttribute('aria-label', name);
  }
  frame.dataset.mediaId = media.id;
  if (!isDrawnAtOnce(media)) {
    frame.classList.add('is-plain');
    frame.textContent = `${name}: ${tr('Duży obraz. Kliknij, żeby go zobaczyć.')}`;
    return frame;
  }
  const picture = document.createElement('img');
  const box = pictureBox(media);
  picture.alt = isInLink ? name : '';
  picture.width = box.width;
  picture.height = box.height;
  picture.setAttribute('decoding', 'async');
  const src = directUrl({ thread: threadId }, media);
  if (src) {
    picture.setAttribute('loading', 'lazy');
    picture.setAttribute('src', src);
  } else picture.dataset.small = media.id;
  frame.append(picture);
  return frame;
}

function drawPicture(image: Element, { raw, address, label }: Extract<Found, { kind: 'picture' }>, answer: AnswerMedia): HTMLElement {
  const name = label.trim() || fileName(address);
  const isInLink = image.closest('a') !== null;
  const web = externalMarkdownUrl(address);
  if (web) {
    const text = `${name} (${new URL(web).host})`;
    if (isInLink) return element('span', '', text);
    const link = linkTo(text, {});
    link.setAttribute('href', web);
    return link;
  }
  const media = answer.media.find((m) => m.src === raw);
  const removal = media && answer.removed?.[media.id];
  if (removal && !isInLink) return withNote(name, { mediaId: media.id }, answer.tr(REMOVED[removal]));
  if (!removal && media?.kind === 'image' && !hasOwnCard(media)) return drawn(media, name, isInLink, answer);
  if (isInLink) return element('span', '', name);
  // The card of a file is under the message, that of what was handed over stands for itself in the turn.
  if (media) return linkTo(name, { mediaId: media.id });
  if (answer.isPending) return element('span', 'chat-md-wait', name);
  return withNote(name, { chatLink: address }, answer.tr('nie udało się tu pokazać'));
}

/** The chat's own part of `renderMarkdown`. */
export const chatMarkdown = (answer: AnswerMedia): MarkdownChatOptions => ({
  parse(text) {
    found = [];
    return marked.parse(text, { async: false });
  },
  finish(fragment) {
    // A number that the agent wrote itself leads to something of this same block, or to nothing.
    const at = (address: string | null): Found | undefined => (address?.startsWith(PLACE) ? found[Number(address.slice(PLACE.length))] : undefined);
    fragment.querySelectorAll('img').forEach((image) => {
      const one = at(image.getAttribute('src'));
      if (one?.kind === 'picture') image.replaceWith(drawPicture(image, one, answer));
    });
    fragment.querySelectorAll('a').forEach((link) => {
      const one = at(link.getAttribute('href'));
      if (one?.kind !== 'link') return;
      link.setAttribute('href', '#');
      link.dataset.chatLink = one.address;
      if (!link.title) link.title = one.address;
    });
    found = [];
  },
});

/** Tells apart the html of the same block in two messages: only its pictures differ. */
export function mediaKey(raw: string, { threadId, media, removed = {}, isPending }: AnswerMedia): string {
  if (!raw.includes('![')) return '';
  return isPending ? 'wait' : [threadId, ...media.filter((m) => m.src && raw.includes(m.src)).map((m) => m.id + (removed[m.id] ?? ''))].join(' ');
}
