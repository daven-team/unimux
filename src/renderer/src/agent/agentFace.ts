/** What stands for an agent in the window: its face and colour, its job and its first tasks. What its file leaves open gets a default that fits. */
import { CLAUDE_TINTS, DEFAULTS, FACE_COLORS, FACE_IDS, faceHash, isFaceId, nearestTint, OLD_ICON_FACES, type FaceId } from '../../../shared/agentFaces';
import { MAX_DISPLAY_NAME, shortLine } from '../../../shared/agentNames';
import { foldText } from '../../../shared/noteTools';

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
  // Not the part of the number that chooses the colour, or every face of a kind would have the same one.
  return FACE_IDS[Math.floor(faceHash(name) / DEFAULTS) % DEFAULTS];
}

/** The tint nearest to the colour of the file (`written` as `#rrggbb`), else to what Claude Code calls it, else one of the first eight, always the same for a name. */
export function faceColor(written: string | null, claudeColor: string | null | undefined, name: string): string {
  if (written) return FACE_COLORS[nearestTint(written) - 1];
  if (claudeColor && Object.hasOwn(CLAUDE_TINTS, claudeColor)) return FACE_COLORS[CLAUDE_TINTS[claudeColor] - 1];
  return FACE_COLORS[faceHash(name) % DEFAULTS];
}

/** The job as the file says it, else the first sentence of its description. */
export function jobOf(title: string | null | undefined, description: string): string {
  const own = shortLine(title ?? '', MAX_TITLE);
  return own || shortLine(description.split(/(?<=[.!?])\s+(?=\p{Lu})/u)[0].replace(/\.\s*$/, ''), MAX_TITLE);
}

/** The first tasks of a file as the user reads them. What a click puts into the message is the same text. */
export const startersOf = (starters: readonly string[] | undefined): string[] =>
  (starters ?? []).map((text) => shortLine(text, MAX_STARTER)).filter(Boolean).slice(0, MAX_STARTERS);
