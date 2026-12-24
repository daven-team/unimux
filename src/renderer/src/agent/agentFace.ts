/** What stands for an agent in the window: its picture and colour, its job and its first tasks. What its file leaves open gets a default that fits. */
import { CLAUDE_FACE_COLORS, FACE_COLORS, WINDOW_BG } from '../theme/tokens';
import type { IconName } from '../ui/icons/registry';

export const MAX_DISPLAY_NAME = 60;
export const MAX_TITLE = 80;
export const MAX_STARTERS = 3;
export const MAX_STARTER = 160;

/** The pictures the editor offers and an agent may choose (`AGENT_ICONS` of unimux-mcp). */
export const FACE_ICONS = [
  'agent', 'sparkle', 'search', 'eye', 'shield', 'checklist', 'edit', 'note', 'snippet', 'terminal', 'branch', 'database', 'chart', 'dashboard', 'palette', 'tag',
] as const satisfies readonly IconName[];
export type FaceIcon = (typeof FACE_ICONS)[number];

/** The start of a word tells the job; the first line that finds one wins. */
const ICON_WORDS: readonly (readonly [FaceIcon, string])[] = [
  ['shield', 'secur|bezpiecz|audit|pentest|vulnerab'],
  ['database', 'sql|database|postgres|mysql|migrat|migrac|baz'],
  ['checklist', 'test|qa|verif'],
  ['eye', 'review|recenz|critic|inspect'],
  ['search', 'bug|debug|bled|blad|research|search|investigat|explor|find|hunt'],
  ['tag', 'releas|wydan|publish|version|changelog'],
  ['branch', 'refactor|refaktor|git|merg|commit'],
  ['dashboard', 'dashboard'],
  ['chart', 'chart|report|raport|metric|analy|statist'],
  ['palette', 'design|ui|ux|css|styl|frontend|front'],
  ['note', 'doc|dokument|writ|note|translat|tlumacz|blog|copy'],
  ['terminal', 'devops|ops|infra|shell|script|deploy|docker|server|backend'],
  ['snippet', 'cod|kod|develop|dev|engineer|program|implement|build'],
];
const ICON_RULES = ICON_WORDS.map(([icon, words]) => [icon, new RegExp(`(?:^|[^a-z])(?:${words})`)] as const);

const isFaceIcon = (icon: string): icon is FaceIcon => (FACE_ICONS as readonly string[]).includes(icon);

/** The picture the file names, else the one that fits the name, else the description. */
export function faceIcon(written: string | null | undefined, name: string, description: string): FaceIcon {
  if (written && isFaceIcon(written)) return written;
  for (const text of [name, description]) {
    const found = ICON_RULES.find(([, words]) => words.test(text.toLowerCase()));
    if (found) return found[0];
  }
  return 'agent';
}

const CONTRAST = 4.5;

const parts = (hex: string): number[] => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

function luminance(rgb: readonly number[]): number {
  const [r, g, b] = rgb.map((part) => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** `#rrggbb`, made lighter until it can be read on the surfaces of the app: a file may name any colour. */
export function readableColor(hex: string): string {
  const colour = parts(hex);
  // The page and its cards are a little lighter than this.
  const back = luminance(parts(WINDOW_BG)) + 0.05;
  for (let white = 0; white <= 1; white += 0.05) {
    const mixed = colour.map((part) => Math.round(part + (255 - part) * white));
    if ((luminance(mixed) + 0.05) / back >= CONTRAST + 0.5) return `#${mixed.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
  }
  return hex;
}

/** The colour of the file (`written` as `#rrggbb`), else what Claude Code calls it, else one of the tints, always the same for a name. */
export function faceColor(written: string | null, claudeColor: string | null | undefined, name: string): string {
  if (written) return readableColor(written);
  if (claudeColor && Object.hasOwn(CLAUDE_FACE_COLORS, claudeColor)) return CLAUDE_FACE_COLORS[claudeColor];
  let sum = 0;
  for (const char of name) sum = (sum * 31 + char.codePointAt(0)!) % 65_521;
  return FACE_COLORS[sum % FACE_COLORS.length];
}

/** A text of a file on one line, without the characters that nobody sees or that turn the text around, and never longer than `max`. */
export function shortLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  const chars = [...line];
  return chars.length <= max ? line : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/** The job as the file says it, else the first sentence of its description. */
export function jobOf(title: string | null | undefined, description: string): string {
  const own = shortLine(title ?? '', MAX_TITLE);
  return own || shortLine(description.split(/(?<=[.!?])\s+(?=\p{Lu})/u)[0].replace(/\.\s*$/, ''), MAX_TITLE);
}

/** The first tasks of a file as the user reads them. What a click puts into the message is the same text. */
export const startersOf = (starters: readonly string[] | undefined): string[] =>
  (starters ?? []).map((text) => shortLine(text, MAX_STARTER)).filter(Boolean).slice(0, MAX_STARTERS);
