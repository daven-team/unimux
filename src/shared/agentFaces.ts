/**
 * The faces of agents: eight characters of our own, their moods, and which one stands for whom. No React and no styles, so the
 * window, the pages on the desktop and the pictures of notifications all draw the same outlines from here.
 */
import { BUILTIN_PROVIDER_IDS, type BuiltinProviderId } from './providers.gen';
import type { ProviderId } from './providers';

/** In the order the picker shows them (`AGENT_ICONS` of unimux-mcp). */
export const FACE_IDS = ['owl', 'cat', 'bear', 'robot', 'sprout', 'hedgehog', 'frog', 'rabbit'] as const;
export type FaceId = (typeof FACE_IDS)[number];

export const FACE_MOODS = ['idle', 'working', 'waiting', 'done', 'worried', 'asleep'] as const;
export type FaceMood = (typeof FACE_MOODS)[number];

/** How many tints a face can have (`--face-1` to `--face-8`). */
export const FACE_TINTS = 8;

/** An agent as every surface shows it. */
export interface AgentFaceView {
  agentRef: string;
  name: string;
  face: FaceId;
  provider: ProviderId;
  /** `#rrggbb`. */
  color: string;
  mood: FaceMood;
  builtIn: boolean;
}

export const isFaceId = (value: unknown): value is FaceId => (FACE_IDS as readonly unknown[]).includes(value);

// ---- who has which face ----

/** The pictures of earlier builds. Files keep them; each is shown as one of the characters. */
export const OLD_ICON_FACES = {
  agent: 'robot', sparkle: 'cat', search: 'owl', eye: 'owl', shield: 'bear', checklist: 'bear', edit: 'rabbit', note: 'rabbit',
  snippet: 'hedgehog', terminal: 'robot', branch: 'sprout', database: 'hedgehog', chart: 'frog', dashboard: 'frog', palette: 'cat', tag: 'frog',
} as const satisfies Record<string, FaceId>;

/**
 * The character and the tint (1 to 8) of an agent that comes with its provider. No two are the same, those most people have
 * differ in their shape too, and no tint is near the colour of the provider's own mark.
 */
export const BUILT_IN_FACES: Readonly<Record<BuiltinProviderId, { face: FaceId; tint: number }>> = {
  claude: { face: 'cat', tint: 1 },
  codex: { face: 'robot', tint: 8 },
  gemini: { face: 'owl', tint: 5 },
  opencode: { face: 'frog', tint: 6 },
  cursor: { face: 'rabbit', tint: 3 },
  grok: { face: 'bear', tint: 4 },
  antigravity: { face: 'hedgehog', tint: 2 },
  copilot: { face: 'sprout', tint: 7 },
  cline: { face: 'bear', tint: 2 },
  kimi: { face: 'cat', tint: 6 },
  mistral: { face: 'owl', tint: 8 },
  devin: { face: 'robot', tint: 4 },
  pi: { face: 'sprout', tint: 6 },
  qwen: { face: 'hedgehog', tint: 5 },
  goose: { face: 'rabbit', tint: 7 },
};

/** Always the same number for a text. */
export function faceHash(text: string): number {
  let sum = 0;
  for (const char of text) sum = (sum * 31 + char.codePointAt(0)!) % 65_521;
  return sum;
}

const FREE_FACES = FACE_IDS.flatMap((face) => Array.from({ length: FACE_TINTS }, (_, i) => ({ face, tint: i + 1 })))
  .filter(({ face, tint }) => !BUILTIN_PROVIDER_IDS.some((id) => BUILT_IN_FACES[id].face === face && BUILT_IN_FACES[id].tint === tint));

/** The face of the agent that comes with a provider; one the user added gets a face none of ours has. */
export function builtInFace(provider: ProviderId): { face: FaceId; tint: number } {
  if (Object.hasOwn(BUILT_IN_FACES, provider)) return BUILT_IN_FACES[provider as BuiltinProviderId];
  return FREE_FACES[faceHash(provider) % FREE_FACES.length];
}

// ---- the outlines ----

/** The box every outline is drawn in. */
export const FACE_BOX = 32;

/** `body` is the colour of the agent, `deep` and `pale` are mixed from it, `ink` and `light` are the eyes and the mouth. */
export type FaceFill = 'body' | 'deep' | 'pale' | 'ink' | 'light';
export interface FacePart {
  d: string;
  fill?: FaceFill;
  /** An ink line of this width instead of a fill. */
  line?: number;
}

export interface FaceDrawing {
  head: readonly FacePart[];
  /** Apart from the head: only they move. */
  eyes: readonly FacePart[];
  mouth: readonly FacePart[];
}

interface Character {
  head: readonly (FacePart & {
    /** Left out where a pixel is worth two of the box. */
    isFine?: true;
  })[];
  /** The middle of each eye, and its radius. */
  eyes: readonly [left: number, right: number, y: number, r: number];
  mouth: { y: number; width: number; /** Two small arcs side by side. */ isMuzzle?: true; /** A nose is drawn above it. */ hasNose?: true };
}

const num = (value: number): string => String(Math.round(value * 100) / 100);
const oval = (x: number, y: number, rx: number, ry = rx): string =>
  `M${num(x - rx)} ${num(y)}a${num(rx)} ${num(ry)} 0 1 1 ${num(2 * rx)} 0a${num(rx)} ${num(ry)} 0 1 1 ${num(-2 * rx)} 0Z`;

const CHARACTERS: Readonly<Record<FaceId, Character>> = {
  owl: {
    head: [
      { fill: 'body', d: 'M4.6 5.1C4.3 3.6 5.6 2.9 6.8 3.7C9.3 5.5 12.4 6.3 16 6.3S22.7 5.5 25.2 3.7C26.4 2.9 27.7 3.6 27.4 5.1Q27 7.4 27.6 9.8Q28.4 12.6 28.4 17.4C28.4 25 23.4 29.4 16 29.4S3.6 25 3.6 17.4Q3.6 12.6 4.4 9.8Q5 7.4 4.6 5.1Z' },
      { fill: 'pale', d: oval(10.9, 15.4, 4.9) + oval(21.1, 15.4, 4.9) },
      { fill: 'deep', d: 'M14.3 18.7Q16 17.7 17.7 18.7Q18.3 19.1 17.9 19.8L16.6 22.2Q16 23.1 15.4 22.2L14.1 19.8Q13.7 19.1 14.3 18.7Z' },
    ],
    eyes: [10.9, 21.1, 15.4, 2.3],
    mouth: { y: 0, width: 0 },
  },
  cat: {
    head: [
      { fill: 'body', d: 'M4 5.3C4 3.2 5.7 2.6 7.2 3.8L11.6 7.3Q16 6.3 20.4 7.3L24.8 3.8C26.3 2.6 28 3.2 28 5.3L28.1 12.4Q29 15 29 18.2C29 25.4 23.8 29.4 16 29.4S3 25.4 3 18.2Q3 15 3.9 12.4Z' },
      { fill: 'deep', isFine: true, d: 'M6.4 7.2Q6.4 6.2 7.2 6.8L9.9 8.9Q7.9 9.9 6.6 11.7ZM25.6 7.2Q25.6 6.2 24.8 6.8L22.1 8.9Q24.1 9.9 25.4 11.7Z' },
    ],
    eyes: [10.8, 21.2, 16.6, 2.1],
    mouth: { y: 21, width: 3.4, isMuzzle: true },
  },
  bear: {
    head: [
      { fill: 'body', d: `${oval(7.4, 8.1, 4.7)}${oval(24.6, 8.1, 4.7)}M16 5.9C23.6 5.9 28.7 10.7 28.7 17.7S23.6 29.4 16 29.4S3.3 24.7 3.3 17.7S8.4 5.9 16 5.9Z` },
      { fill: 'deep', isFine: true, d: 'M5.3 9.9A2.6 2.6 0 0 1 9.3 6.8Q6.9 8 5.3 9.9ZM26.7 9.9A2.6 2.6 0 0 0 22.7 6.8Q25.1 8 26.7 9.9Z' },
      { fill: 'pale', d: oval(16, 22.4, 5.5, 4.4) },
      { fill: 'ink', isFine: true, d: oval(16, 20.6, 1.7, 1.2) },
    ],
    eyes: [10.6, 21.4, 15.9, 2],
    mouth: { y: 23, width: 2, hasNose: true },
  },
  robot: {
    head: [
      { fill: 'deep', d: `M15.1 5.2H16.9V10H15.1Z${oval(16, 4.4, 2.3)}M4.4 15.4V23H3.2Q1 23 1 20.8V17.6Q1 15.4 3.2 15.4ZM27.6 15.4V23H28.8Q31 23 31 20.8V17.6Q31 15.4 28.8 15.4Z` },
      { fill: 'body', d: 'M10 8.8H22Q28.4 8.8 28.4 15.2V23Q28.4 29.4 22 29.4H10Q3.6 29.4 3.6 23V15.2Q3.6 8.8 10 8.8Z' },
      { fill: 'pale', d: 'M10.8 12.6H21.2Q24.8 12.6 24.8 16.2V21.8Q24.8 25.4 21.2 25.4H10.8Q7.2 25.4 7.2 21.8V16.2Q7.2 12.6 10.8 12.6Z' },
    ],
    eyes: [11.8, 20.2, 17.4, 2],
    mouth: { y: 21.8, width: 2 },
  },
  sprout: {
    head: [
      { fill: 'deep', d: 'M15.1 11Q15.3 8.6 14.3 7.3C9.9 8 6.4 6 5.8 2.3Q5.7 1.4 6.7 1.5C11.4 1.5 14.7 3 15.9 5.9C17.5 3.1 20.8 1.4 25.3 1.6Q26.3 1.7 26 2.6C24.8 6 21.6 7.8 17.4 7.3Q16.8 8.8 16.9 11Z' },
      { fill: 'body', d: 'M16 9.6C23.8 9.6 28.6 13.6 28.6 19.6S23.6 29.4 16 29.4S3.4 25.6 3.4 19.6S8.2 9.6 16 9.6Z' },
    ],
    eyes: [11, 21, 18.4, 2.1],
    mouth: { y: 22.8, width: 2.4 },
  },
  hedgehog: {
    head: [
      { fill: 'body', d: 'M16 2.6Q16.7 2.6 17.1 3.3L19.1 6.6L22.7 4.8Q24.2 4.2 24.3 5.8L24.6 9.6L28.2 9.9Q29.8 10.2 29 11.6L27.2 14.7L30.2 16.8Q31.2 17.8 29.9 18.7L28.4 19.8C28.5 25.8 23.6 29.4 16 29.4S3.5 25.8 3.6 19.8L2.1 18.7Q.8 17.8 1.8 16.8L4.8 14.7L3 11.6Q2.2 10.2 3.8 9.9L7.4 9.6L7.7 5.8Q7.8 4.2 9.3 4.8L12.9 6.6L14.9 3.3Q15.3 2.6 16 2.6Z' },
      { fill: 'pale', d: 'M16 13.6C18.4 11.3 25 12.6 25 19.2C25 24.6 21.2 27.6 16 27.6S7 24.6 7 19.2C7 12.6 13.6 11.3 16 13.6Z' },
      { fill: 'ink', isFine: true, d: oval(16, 21.6, 1.6, 1.2) },
    ],
    eyes: [11.6, 20.4, 18, 1.9],
    mouth: { y: 24, width: 1.9, hasNose: true },
  },
  frog: {
    head: [
      { fill: 'body', d: `${oval(9, 9, 5.7)}${oval(23, 9, 5.7)}M16 8.2C24.4 8.2 29.4 12.6 29.4 19S24.2 29.4 16 29.4S2.6 25.4 2.6 19S7.6 8.2 16 8.2Z` },
      { fill: 'pale', d: oval(9.2, 9.3, 3.7) + oval(22.8, 9.3, 3.7) },
    ],
    eyes: [9.2, 22.8, 9.3, 2.1],
    mouth: { y: 19.6, width: 5.2 },
  },
  rabbit: {
    head: [
      { fill: 'body', d: 'M10.4 1C13.6 1 14.6 5.8 14.5 10.4Q16 10.2 17.5 10.4C17.4 5.8 18.4 1 21.6 1C25.4 1 25.2 7.6 23.3 12.1C26.7 13.8 28.4 16.6 28.4 20.1C28.4 25.8 23.4 29.4 16 29.4S3.6 25.8 3.6 20.1C3.6 16.6 5.3 13.8 8.7 12.1C6.8 7.6 6.6 1 10.4 1Z' },
      { fill: 'deep', isFine: true, d: 'M10.5 3.4C12 3.4 12.7 6.6 12.7 10.3Q11.6 10.5 10.7 10.9C9 7.4 8.8 3.4 10.5 3.4ZM21.5 3.4C20 3.4 19.3 6.6 19.3 10.3Q20.4 10.5 21.3 10.9C23 7.4 23.2 3.4 21.5 3.4Z' },
    ],
    eyes: [10.8, 21.2, 18.5, 2.1],
    mouth: { y: 22.6, width: 3.2, isMuzzle: true },
  },
};

const curve = (x: number, y: number, width: number, bend: number): string =>
  `M${num(x - width)} ${num(y)}Q${num(x)} ${num(y + bend)} ${num(x + width)} ${num(y)}`;

function eyesOf({ eyes: [left, right, y, r], mouth }: Character, mood: FaceMood, isSmall: boolean): FacePart[] {
  const both = (draw: (x: number, side: 1 | -1) => string): string => draw(left, 1) + draw(right, -1);
  const line = isSmall ? 2.4 : 1.7;
  if (mood === 'done') return [{ line, d: both((x) => curve(x, y + 0.9, 2.3, -3.6)) }];
  if (mood === 'asleep') return [{ line, d: both((x) => curve(x, y - 0.2, 2.3, 2.6)) }];
  const size = r * (isSmall ? 1.2 : 1) * (mood === 'waiting' ? 1.22 : mood === 'worried' ? 0.92 : 1);
  const [dx, dy] = mood === 'working' ? [isSmall ? 1.2 : 0.9, 0.9] : mood === 'waiting' ? [0, -0.6] : mood === 'worried' ? [0, 0.7] : [0, 0];
  const parts: FacePart[] = [{ fill: 'ink', d: both((x) => oval(x + dx, y + dy, size)) }];
  if (!isSmall) parts.push({ fill: 'light', d: both((x) => oval(x + dx + size * 0.34, y + dy - size * 0.36, size * 0.33)) });
  if (mood !== 'worried') return parts;
  // The brows with the inner ends up: worried, not angry. In a small face they run into the eyes and the mouth says it; one
  // without a mouth has them longer, heavier and further up.
  if (!isSmall) parts.push({ line: 1.5, d: both((x, side) => `M${num(x - 2.3 * side)} ${num(y - 2.7)}L${num(x + 1.7 * side)} ${num(y - 4.2)}`) });
  else if (mouth.width === 0) parts.push({ line: 2.2, d: both((x, side) => `M${num(x - 4.5 * side)} ${num(y - 3.2)}L${num(x + 2.5 * side)} ${num(y - 6.8)}`) });
  return parts;
}

function mouthOf({ y, width, isMuzzle, hasNose }: Character['mouth'], mood: FaceMood, isSmall: boolean): FacePart[] {
  if (width === 0) return [];
  const line = isSmall ? 2 : 1.5;
  if (mood === 'waiting') {
    const size = isSmall ? 1.7 : hasNose ? 1.1 : 1.45;
    return [{ fill: 'ink', d: oval(16, y + (hasNose && !isSmall ? 1.7 : 1.1), size, size * 1.1) }];
  }
  if (mood === 'worried') return [{ line, d: curve(16, y + 1.9, width, -2.6) }];
  if (mood === 'asleep') return [{ line, d: `M${num(16 - Math.min(width, 2) * 0.6)} ${num(y + 0.9)}h${num(Math.min(width, 2) * 1.2)}` }];
  if (mood === 'done') return [{ fill: 'ink', d: `M${num(16 - width - 0.5)} ${num(y - 0.3)}h${num(2 * width + 1)}Q${num(16 + width + 0.2)} ${num(y + 3.7)} 16 ${num(y + 3.7)}T${num(16 - width - 0.5)} ${num(y - 0.3)}Z` }];
  if (isMuzzle && !isSmall) return [{ line, d: `M${num(16 - width)} ${num(y)}a${num(width / 2)} ${num(width / 2.4)} 0 0 0 ${num(width)} 0a${num(width / 2)} ${num(width / 2.4)} 0 0 0 ${num(width)} 0` }];
  return [{ line, d: curve(16, y, width, 2.6) }];
}

const drawings = new Map<string, FaceDrawing>();

/** `isSmall`: under 28 px, with fewer and heavier parts. */
export function faceDrawing(face: FaceId, mood: FaceMood, isSmall: boolean): FaceDrawing {
  const key = `${face} ${mood} ${isSmall}`;
  let drawing = drawings.get(key);
  if (!drawing) {
    const character = CHARACTERS[face];
    drawing = {
      head: character.head.flatMap(({ isFine, ...part }) => (isFine && isSmall ? [] : [part])),
      eyes: eyesOf(character, mood, isSmall),
      mouth: mouthOf(character.mouth, mood, isSmall),
    };
    drawings.set(key, drawing);
  }
  return drawing;
}

/** From this size on a face is drawn with all its parts. */
export const FULL_FACE_PX = 28;

const INK = '#1b1c20';
const LIGHT = '#ffffff';

function mixed(hex: string, other: string, share: number): string {
  const part = (text: string, at: number) => parseInt(text.slice(at, at + 2), 16);
  return `#${[1, 3, 5].map((at) => Math.round(part(hex, at) * (1 - share) + part(other, at) * share).toString(16).padStart(2, '0')).join('')}`;
}

const palettes = new Map<string, Readonly<Record<FaceFill, string>>>();

/** Every colour of a face from the one of its agent (`#rrggbb`). */
export function facePalette(color: string): Readonly<Record<FaceFill, string>> {
  let palette = palettes.get(color);
  if (!palette) {
    palette = { body: color, deep: mixed(color, INK, 0.3), pale: mixed(color, LIGHT, 0.55), ink: INK, light: LIGHT };
    // Any `#rrggbb` may come from a file.
    if (palettes.size > 200) palettes.clear();
    palettes.set(color, palette);
  }
  return palette;
}

/** The whole face as text, for the pages without React and for pictures. `color` is `#rrggbb`. */
export function faceSvg({ face, color, mood = 'idle', size }: { face: FaceId; color: string; mood?: FaceMood; size: number }): string {
  const palette = facePalette(/^#[0-9a-f]{6}$/i.test(color) ? color : LIGHT);
  const { head, eyes, mouth } = faceDrawing(face, mood, size < FULL_FACE_PX);
  const paths = [...head, ...eyes, ...mouth].map(({ d, fill, line }) => (line
    ? `<path d="${d}" fill="none" stroke="${palette.ink}" stroke-width="${line}" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="${d}" fill="${palette[fill ?? 'ink']}"/>`));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${FACE_BOX} ${FACE_BOX}" width="${size}" height="${size}">${paths.join('')}</svg>`;
}
