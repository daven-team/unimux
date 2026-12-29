/**
 * The faces of agents: eight plush characters, their moods and tints, which one stands for whom, and the picture of each
 * (`resources/faces`, made by scripts/gen-faces.mjs). No React and no styles, so every window and page shows the same ones.
 */
import { FACE_PICTURES } from './facePictures.gen';
import type { BuiltinProviderId } from './providers.gen';
import type { ProviderId } from './providers';

/** In the order the picker shows them (`AGENT_ICONS` of unimux-mcp). The words stand in the files of agents, so they stay; what each looks like says faceLooks.ts. */
export const FACE_IDS = ['owl', 'cat', 'bear', 'robot', 'sprout', 'hedgehog', 'frog', 'rabbit'] as const;
export type FaceId = (typeof FACE_IDS)[number];

export const FACE_MOODS = ['idle', 'working', 'waiting', 'done', 'worried', 'asleep'] as const;
export type FaceMood = (typeof FACE_MOODS)[number];
/** What a face does: its mood, or its part in a conversation. */
export type Life = FaceMood | 'thinking' | 'listening' | 'speaking';

/**
 * The tints of the plush, by their number from 1: periwinkle, violet, pink, orange, amber, green, teal, blue, coral, brown.
 * Mid tones for the light and the dark theme alike: 3:1 on white and on near-black, amber 2.7 on white, where 3 would be a brown.
 */
export const FACE_COLORS: readonly string[] = Object.freeze([
  '#7686ee', '#a878e4', '#cf6fa2', '#d77433', '#c89224', '#509f55', '#219e9b', '#3f94d5', '#e0626c', '#b4855d',
]);

/** The words Claude Code writes for a colour, as the number of a tint. */
export const CLAUDE_TINTS: Readonly<Record<string, number>> = Object.freeze({ purple: 2, pink: 3, red: 9, orange: 4, yellow: 5, green: 6, cyan: 7, blue: 8 });

/** An agent as every surface shows it. */
export interface AgentFaceView {
  agentRef: string;
  name: string;
  face: FaceId;
  provider: ProviderId;
  /** One of `FACE_COLORS`. */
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
 * The character and the number of the tint of an agent that comes with its provider. No two are the same, those most people have
 * differ in their shape too, and no tint is near the colour of the provider's own mark.
 */
export const BUILT_IN_FACES: Readonly<Record<BuiltinProviderId, { face: FaceId; tint: number }>> = {
  claude: { face: 'cat', tint: 2 },
  codex: { face: 'robot', tint: 10 },
  gemini: { face: 'owl', tint: 4 },
  opencode: { face: 'frog', tint: 3 },
  cursor: { face: 'rabbit', tint: 7 },
  grok: { face: 'bear', tint: 8 },
  antigravity: { face: 'hedgehog', tint: 9 },
  copilot: { face: 'sprout', tint: 6 },
  cline: { face: 'bear', tint: 5 },
  kimi: { face: 'cat', tint: 7 },
  mistral: { face: 'owl', tint: 8 },
  devin: { face: 'robot', tint: 3 },
  pi: { face: 'sprout', tint: 1 },
  qwen: { face: 'hedgehog', tint: 6 },
  goose: { face: 'rabbit', tint: 1 },
};

/** Always the same number for a text. */
export function faceHash(text: string): number {
  let sum = 0;
  for (const char of text) sum = (sum * 31 + char.codePointAt(0)!) % 65_521;
  return sum;
}

/** Out of this many comes what a file leaves open, the character and the tint: as many as there were at first, so nobody changes when more come. */
export const DEFAULTS = 8;

const FREE_FACES = FACE_IDS.flatMap((face) => FACE_COLORS.map((_, i) => ({ face, tint: i + 1 })))
  .filter(({ face, tint }) => !Object.values(BUILT_IN_FACES).some((own) => own.face === face && own.tint === tint));

/** The face of the agent that comes with a provider; one the user added gets a face none of ours has. */
export function builtInFace(provider: ProviderId): { face: FaceId; tint: number } {
  if (Object.hasOwn(BUILT_IN_FACES, provider)) return BUILT_IN_FACES[provider as BuiltinProviderId];
  return FREE_FACES[faceHash(provider) % FREE_FACES.length];
}

// ---- the tint of a colour ----

/** Lightness and the two axes of colour of `#rrggbb` as the eye sees them (OKLab). */
function seen(hex: string): readonly [l: number, a: number, b: number] {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  const x = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const y = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const z = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * x + 0.793617785 * y - 0.0040720468 * z, 1.9779984951 * x - 2.428592205 * y + 0.4505937099 * z, 0.0259040371 * x + 0.7827717662 * y - 0.808675766 * z];
}

/** Every colour counts as strong as the plush: a pale or a dark blue is still a blue. */
const CHROMA = 0.13;
/** Weaker than this it is a grey, whose hue says nothing. It gets the quietest tint, the brown. */
const GREY = 0.02;
const FOR_GREY = 10;
/** How much lightness counts beside the hue: it tells brown from orange. */
const LIGHTNESS = 0.25;

/** The number of the tint nearest to `#rrggbb`: a file may name any colour. The same rule is in `desk/faces.rs`; `test/fixtures/face-tints.json` holds both. */
export function nearestTint(hex: string): number {
  const exact = FACE_COLORS.indexOf(hex.toLowerCase());
  if (exact >= 0) return exact + 1;
  const place = ([l, a, b]: ReturnType<typeof seen>) => {
    const share = CHROMA / Math.hypot(a, b);
    return [l * LIGHTNESS, a * share, b * share];
  };
  const colour = seen(hex);
  if (!(Math.hypot(colour[1], colour[2]) >= GREY)) return FOR_GREY;
  const own = place(colour);
  const away = FACE_COLORS.map((color) => Math.hypot(...place(seen(color)).map((part, i) => part - own[i])));
  return away.indexOf(Math.min(...away)) + 1;
}

// ---- the pictures ----

/** What shows where a picture does not come: a plain round face in its tint. */
export const plainFace = (color: string): string => `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="18" fill="${FACE_COLORS[nearestTint(color) - 1]}"/><ellipse cx="15" cy="20" rx="2" ry="4"/><ellipse cx="25" cy="20" rx="2" ry="4"/></svg>`,
)}`;

/** The picture of a face, under the folder of the pages of the desktop (`/desk/` for the window). Its folder has another name when the pictures change, so it can be kept for good. */
export const facePicture = ({ face, color, mood = 'idle' }: { face: FaceId; color: string; mood?: FaceMood }): string =>
  `faces/${FACE_PICTURES}/${face}-${nearestTint(color)}-${mood}.webp`;
