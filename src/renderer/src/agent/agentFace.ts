/** What stands for an agent in the window: its face and colour, its job and its first tasks. What its file leaves open gets a default that fits. */
import { FACE_IDS, faceHash, isFaceId, OLD_ICON_FACES, type FaceId } from '../../../shared/agentFaces';
import { MAX_DISPLAY_NAME, shortLine } from '../../../shared/agentNames';
import { foldText } from '../../../shared/noteTools';
import { CLAUDE_FACE_COLORS, FACE_COLORS, FACE_GROUND } from '../theme/tokens';

export { MAX_DISPLAY_NAME, shortLine };
export const MAX_TITLE = 80;
export const MAX_STARTERS = 3;
export const MAX_STARTER = 160;

/** The start of a word tells the job, without Polish letters (`foldText`); the first line that finds one wins. */
const FACE_WORDS: readonly (readonly [FaceId, string])[] = [
  ['bear', 'secur|bezpiecz|audit|pentest|vulnerab'],
  ['hedgehog', 'sql|database|postgres|mysql|migrat|migrac|baz'],
  ['bear', 'test|qa|verif'],
  ['owl', 'review|recenz|critic|inspect|bug|debug|bled|blad|research|search|investigat|explor|find|hunt'],
  ['frog', 'releas|wydan|publish|version|changelog'],
  ['sprout', 'refactor|refaktor|git|merg|commit'],
  ['frog', 'dashboard|chart|report|raport|metric|analy|statist'],
  ['cat', 'design|ui|ux|css|styl|frontend|front'],
  ['rabbit', 'docs|document|dokument|writ|note|translat|tlumacz|blog|copy'],
  ['robot', 'devops|ops|infra|shell|script|deploy|docker|server|backend'],
  ['hedgehog', 'cod|kod|develop|dev|engineer|program|implement|build'],
];
const FACE_RULES = FACE_WORDS.map(([face, words]) => [face, new RegExp(`(?:^|[^a-z])(?:${words})`)] as const);

/** The character the file names, also by a picture of an earlier build, else one that fits the name or the description, else always the same for a name. */
export function faceOf(written: string | null | undefined, name: string, description: string): FaceId {
  if (isFaceId(written)) return written;
  if (written && Object.hasOwn(OLD_ICON_FACES, written)) return OLD_ICON_FACES[written as keyof typeof OLD_ICON_FACES];
  for (const text of [name, description]) {
    const found = FACE_RULES.find(([, words]) => words.test(foldText(text)));
    if (found) return found[0];
  }
  // Not the part of the number that chooses the colour, or every owl would have the same one.
  return FACE_IDS[Math.floor(faceHash(name) / FACE_COLORS.length) % FACE_IDS.length];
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
  const back = luminance(parts(FACE_GROUND)) + 0.05;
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
  return FACE_COLORS[faceHash(name) % FACE_COLORS.length];
}

/** The job as the file says it, else the first sentence of its description. */
export function jobOf(title: string | null | undefined, description: string): string {
  const own = shortLine(title ?? '', MAX_TITLE);
  return own || shortLine(description.split(/(?<=[.!?])\s+(?=\p{Lu})/u)[0].replace(/\.\s*$/, ''), MAX_TITLE);
}

/** The first tasks of a file as the user reads them. What a click puts into the message is the same text. */
export const startersOf = (starters: readonly string[] | undefined): string[] =>
  (starters ?? []).map((text) => shortLine(text, MAX_STARTER)).filter(Boolean).slice(0, MAX_STARTERS);
