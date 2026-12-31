// Voice: dictation into a chat and the spoken conversation with an agent. The settings (`settings.voice`, additive: absent means
// the defaults and it is never written in defaultState; Rust twin: unimux-state `normalize::voice::normalize_voice`), what the
// backend says about its models, and the calls of `window.mc.voice`. Pure, no I/O.
import type { MessageKey } from './i18n';
import { isLanguage, type Language } from './languages';

/** The models that hear, and the one that speaks. `quick`: a small one, with other files for other languages. */
export type HearModelId = 'quick' | 'parakeet-ultra' | 'parakeet-redux';
export type QuickPackId = 'quick-pl' | 'quick-en' | 'quick-es-pt' | 'quick-de-fr';
export type SpeakerId = 'f1' | 'f2' | 'm1' | 'm2';
export type VoicePackId = Exclude<HearModelId, 'quick'> | QuickPackId | 'supertonic-3';
/** The global key of a conversation in which the user holds a key to speak. */
export type TalkKey = 'Ctrl+Shift+Space' | 'Ctrl+Shift+F9' | 'Ctrl+Shift+F10';
/** `hold`: speaks while the button or the key is down; `free`: the microphone listens all the time. */
export type TalkMode = 'hold' | 'free';
/** What the user speaks; `auto`: the model finds out by itself. */
export type SpeechLanguage = 'auto' | Language;

export const HEAR_MODELS: readonly HearModelId[] = ['quick', 'parakeet-ultra', 'parakeet-redux'];
/** As they are offered: the two best ones first. */
export const SPEAKERS: readonly SpeakerId[] = ['f2', 'm2', 'f1', 'm1'];
/** The name of a voice, wherever one is chosen. The ids are the ones of the model; the numbers follow the order above. */
const SPEAKER: Record<SpeakerId, { key: MessageKey; params: { n: number } }> = {
  f2: { key: 'Kobiecy {n}', params: { n: 1 } }, m2: { key: 'Męski {n}', params: { n: 1 } }, f1: { key: 'Kobiecy {n}', params: { n: 2 } }, m1: { key: 'Męski {n}', params: { n: 2 } },
};
export const speakerWords = (id: SpeakerId): { key: MessageKey; params: { n: number } } => SPEAKER[id];
/** One of the two that read best. */
export const isBestSpeaker = (id: SpeakerId): boolean => id === 'f2' || id === 'm2';
export const TALK_KEYS: readonly TalkKey[] = ['Ctrl+Shift+Space', 'Ctrl+Shift+F9', 'Ctrl+Shift+F10'];
export const TALK_MODES: readonly TalkMode[] = ['hold', 'free'];
export const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;
/** The silence in ms after which a sentence of a `free` conversation is sent. */
export const PAUSES = [800, 1200, 2000] as const;

/** Longest id and name of a chosen microphone. */
export const MAX_MICROPHONE_ID = 200;
export const MAX_MICROPHONE_LABEL = 120;
export interface Microphone { id: string; label: string }

export interface VoiceSettings {
  /** Absent: `hearModelOf` says it. */
  hearModel?: HearModelId;
  speaker?: SpeakerId;
  mode?: TalkMode;
  speed?: (typeof SPEEDS)[number];
  pauseMs?: (typeof PAUSES)[number];
  /** Absent: the one of the system. */
  microphone?: Microphone;
  talkKey?: TalkKey;
  /** Absent: `speechLanguage` says it. */
  language?: SpeechLanguage;
}

type Open = 'hearModel' | 'microphone' | 'language';
export type ResolvedVoice = Required<Omit<VoiceSettings, Open>> & Pick<VoiceSettings, Open>;

export const VOICE_DEFAULTS = {
  speaker: 'f2', mode: 'hold', speed: 1, pauseMs: 1200, talkKey: 'Ctrl+Shift+Space',
} as const satisfies ResolvedVoice;

const isOneOf = <T>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

/** A chosen microphone: an id of 1 to 200 characters and a name, cut to 120. */
function normalizeMicrophone(v: unknown): Microphone | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const { id, label } = v as Record<string, unknown>;
  if (typeof id !== 'string' || id === '' || id.length > MAX_MICROPHONE_ID || typeof label !== 'string') return undefined;
  return { id, label: label.slice(0, MAX_MICROPHONE_LABEL) };
}

/** A saved `settings.voice`: only known keys with one of their values. Not an object, or nothing valid, is undefined (the key stays absent). */
export function normalizeVoice(v: unknown): VoiceSettings | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const out: VoiceSettings = {};
  if (isOneOf(HEAR_MODELS, r.hearModel)) out.hearModel = r.hearModel;
  if (isOneOf(SPEAKERS, r.speaker)) out.speaker = r.speaker;
  if (isOneOf(TALK_MODES, r.mode)) out.mode = r.mode;
  if (isOneOf(SPEEDS, r.speed)) out.speed = r.speed;
  if (isOneOf(PAUSES, r.pauseMs)) out.pauseMs = r.pauseMs;
  const microphone = normalizeMicrophone(r.microphone);
  if (microphone) out.microphone = microphone;
  if (isOneOf(TALK_KEYS, r.talkKey)) out.talkKey = r.talkKey;
  if (r.language === 'auto' || isLanguage(r.language)) out.language = r.language;
  return Object.keys(out).length ? out : undefined;
}

/** The voice settings in effect: the saved values over the defaults. The model that hears, the microphone and the language stay open. */
export function resolveVoice(v: VoiceSettings | undefined): ResolvedVoice {
  return { ...VOICE_DEFAULTS, ...v };
}

/**
 * The language the user speaks: the one they chose, else the first of the system that is one of ours, else `auto`. Never the one
 * of the app. Without the list of Windows only the first of the browser counts: the WebView adds English to it by itself.
 */
export function speechLanguage(settings: VoiceSettings | undefined, status: Pick<VoiceStatus, 'languages'> | null | undefined, navigatorLanguages: readonly string[]): SpeechLanguage {
  if (settings?.language) return settings.language;
  const known = status?.languages?.length ? status.languages : navigatorLanguages.slice(0, 1);
  return known.map((tag) => tag.toLowerCase().split(/[-_]/)[0]).find(isLanguage) ?? 'auto';
}

/** The language that counts for the model: the chosen one, else the first of the system that is one of ours (Rust: `steer::main_language`). */
const mainLanguage = (language: SpeechLanguage, status: Pick<VoiceStatus, 'languages'> | null | undefined): Language | undefined =>
  (language === 'auto' ? (status?.languages ?? []).map((tag) => tag.toLowerCase().split(/[-_]/)[0]).find(isLanguage) : language);

/** The best one for this language, as measured: for Polish the small one hears as well as the big one, in the others not quite (Rust: `HearModel::best_for`). */
export const bestHearModel = (language: SpeechLanguage, status?: Pick<VoiceStatus, 'languages'> | null): HearModelId => (mainLanguage(language, status) === 'pl' ? 'quick' : 'parakeet-ultra');

/** The model that hears: the one the user chose, else the best one. */
export const hearModelOf = (settings: VoiceSettings | undefined, language: SpeechLanguage, status?: Pick<VoiceStatus, 'languages'> | null): HearModelId => settings?.hearModel ?? bestHearModel(language, status);

/** The files of a model for this language (Rust: `HearModel::pack`). */
export function packOfHear(model: HearModelId, language: SpeechLanguage, status?: Pick<VoiceStatus, 'languages'> | null): VoicePackId {
  if (model !== 'quick') return model;
  switch (mainLanguage(language, status)) {
    case 'pl': return 'quick-pl';
    case 'es': case 'pt': return 'quick-es-pt';
    case 'de': case 'fr': return 'quick-de-fr';
    default: return 'quick-en';
  }
}

// ── what the backend says ───────────────────────────────────────────────────

/** `dictation` needs the model that hears, `talk` also the one that speaks, and `read` (one answer aloud) only that. */
export type VoiceUse = 'dictation' | 'talk' | 'read';
/** `missing`: a model is not there. `noEngine`: this build has no `unimux-voice`. `gone`: the session has ended. */
export type VoiceFault = 'network' | 'disk' | 'damaged' | 'missing' | 'engine' | 'noEngine' | 'cancelled' | 'busy' | 'gone';

export interface VoicePack {
  id: VoicePackId;
  /** The size on the disk. */
  bytes: number;
  done: number;
  /** `absent` with `done` over 0: a download that was broken off and goes on from there. */
  state: 'absent' | 'waiting' | 'loading' | 'checking' | 'ready';
  fault?: VoiceFault;
}

export interface VoiceStatus {
  packs: VoicePack[];
  /** The program `unimux-voice` is installed. */
  isThere: boolean;
  /** The languages of Windows (BCP 47): the preferred first, then the region. Absent elsewhere. */
  languages?: string[];
}

export type VoiceResult<T = {}> = ({ ok: true } & T) | { ok: false; fault: VoiceFault; missingBytes?: number };

/** The speech that runs now (0: none) and the silence after it. */
export interface Heard {
  speechMs: number;
  silenceMs: number;
  /** The words so far while somebody dictates; the ones that count come from `hear`. */
  live?: string;
}

export interface VoiceSound { pcm: Uint8Array; rate: number }

/** Longest text of one `say`. */
export const MAX_SAY = 600;
/** Most bytes of one `feed`. */
export const MAX_FEED = 1024 * 1024;

/** `window.mc.voice`. Which window may call what is checked in Rust (`commands/voice.rs`). */
export interface VoiceApi {
  status(): Promise<VoiceStatus>;
  /** Ends when the pack is ready, failed or cancelled. */
  fetch(pack: VoicePackId): Promise<VoiceResult>;
  /** Keeps the part that is there; a `prepare` that needs the pack answers `cancelled`. */
  cancelFetch(pack: VoicePackId): Promise<void>;
  /** `busy` while a session uses it. */
  remove(pack: VoicePackId): Promise<VoiceResult>;
  /** Fetches what is missing. The models load by themselves then, and nobody waits for them. */
  prepare(use: VoiceUse): Promise<VoiceResult>;
  /** Only after a click; `busy`: another one runs. `microphones` allows the microphone and takes no sound. */
  open(use: VoiceUse | 'microphones', language: SpeechLanguage): Promise<VoiceResult<{ session: number; key: TalkKey | null }>>;
  /** Sound of the microphone: 16 kHz, mono, i16 LE. A session of `read` hears nothing. */
  feed(session: number, pcm: Uint8Array): Promise<VoiceResult<Heard>>;
  /** The text of all sound since the last `forget`; keeps it. `isDoubtful`: it may well be wrong. */
  hear(session: number, language: SpeechLanguage): Promise<VoiceResult<{ text: string; isDoubtful?: true }>>;
  forget(session: number): Promise<void>;
  /** Without `speaker` the one of the settings. */
  say(session: number, part: { text: string; language: Language; speaker?: SpeakerId }): Promise<VoiceResult<VoiceSound>>;
  /** A `say` under way answers `cancelled`. */
  hush(session: number): Promise<void>;
  /** A fixed sentence in the language of the app. */
  sample(speaker: SpeakerId): Promise<VoiceResult<VoiceSound>>;
  close(session: number): Promise<void>;
  openMicrophoneSettings(): Promise<void>;
}
