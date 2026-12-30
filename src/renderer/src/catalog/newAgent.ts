/** What the page of a new agent holds, and how it becomes the agent. Nothing in it is mandatory. */
import { FACE_COLORS, FACE_IDS, type FaceId } from '../../../shared/agentFaces';
import { MAX_DISPLAY_NAME } from '../../../shared/agentNames';
import type { AgentDefinition } from '../../../shared/catalog';
import type { ModelChoice, PermissionLevel } from '../../../shared/chat';
import { translate } from '../../../shared/i18n';
import type { Language } from '../../../shared/languages';
import type { ProviderId } from '../../../shared/providers';
import type { AgentSummary } from '../agent/agentDirectory';
import type { StarterAgent } from '../starterGallery/types';
import { copyName, definitionFromForm, formFromEntry, withModel } from './agentForm';

export interface NewAgent {
  face: FaceId;
  color: string;
  /** Empty: it is called like its face. */
  name: string;
  /** What it should help with. */
  purpose: string;
  /** `null` until the user chose one: then the file names none, and what the user picks later in a chat counts. */
  model: ({ provider: ProviderId } & ModelChoice) | null;
  /** `null` until the user chose one: the settings say. */
  permission: PermissionLevel | null;
  skills: readonly string[];
  /** With them the purpose only describes the agent. */
  instructions: string;
  /** The ready agent it is made from, with what that filled in, in the language of `name` and `purpose`, and what the user had there before. */
  base: (Pick<StarterAgent, 'id' | 'title' | 'job' | 'skills'> & { before: Filled } & Filled) | null;
}

/** What a ready agent fills in. */
type Filled = Pick<NewAgent, 'name' | 'purpose' | 'face' | 'color'>;

/** A face and a colour that no agent of the list has, by chance. */
export function freeLook(agents: readonly Pick<AgentSummary, 'face' | 'color'>[], random: () => number = Math.random): Pick<NewAgent, 'face' | 'color'> {
  const free = <T,>(all: readonly T[], used: readonly T[]): readonly T[] => (all.some((one) => !used.includes(one)) ? all.filter((one) => !used.includes(one)) : all);
  const isFree = (face: FaceId, color: string): boolean => !agents.some((agent) => agent.face === face && agent.color === color);
  const pairs = (faces: readonly FaceId[], colors: readonly string[]) => faces.flatMap((face) => colors.filter((color) => isFree(face, color)).map((color) => ({ face, color })));
  const best = pairs(free(FACE_IDS, agents.map((a) => a.face)), free(FACE_COLORS, agents.map((a) => a.color)));
  const looks = [best, pairs(FACE_IDS, FACE_COLORS)].find((some) => some.length > 0) ?? FACE_IDS.flatMap((face) => FACE_COLORS.map((color) => ({ face, color })));
  return looks[Math.min(looks.length - 1, Math.floor(random() * looks.length))];
}

export const emptyAgent = (look: Pick<NewAgent, 'face' | 'color'>): NewAgent => ({
  ...look, name: '', purpose: '', model: null, permission: null, skills: [], instructions: '', base: null,
});

/**
 * The form with what a ready agent brings; it takes the place of what another one brought. Words of the user stay: the agent gets
 * them with its own instructions. The full access was given to another agent, so this one asks for it again.
 */
export function withBase(form: NewAgent, item: StarterAgent, language: Language): NewAgent {
  const own = withoutFullAccess(withoutBase(form));
  const { name, purpose, face, color } = own;
  const brought = { name: translate(language, item.title), purpose: translate(language, item.job), face: item.face, color: item.color };
  return {
    ...own,
    ...brought,
    name: name.trim() ? name : brought.name,
    purpose: purpose.trim() ? purpose : brought.purpose,
    skills: [...new Set([...own.skills, ...item.skills])],
    base: { id: item.id, title: item.title, job: item.job, skills: item.skills, ...brought, before: { name, purpose, face, color } },
  };
}

/** The form in another language: what the ready agent `item` filled in and nobody changed is said in `language`, a word of the user stays. */
export function inLanguage(form: NewAgent, item: Pick<StarterAgent, 'id' | 'title' | 'job'> | undefined, language: Language): NewAgent {
  const { base } = form;
  if (!base || item?.id !== base.id) return form;
  const [name, purpose] = [translate(language, item.title), translate(language, item.job)];
  if (name === base.name && purpose === base.purpose) return form;
  return {
    ...form,
    name: form.name === base.name ? name : form.name,
    purpose: form.purpose === base.purpose ? purpose : form.purpose,
    base: { ...base, name, purpose },
  };
}

/** The form as it was before the ready agent filled it in; what the user changed since then stays. */
export function withoutBase(form: NewAgent): NewAgent {
  const { base } = form;
  if (!base) return form;
  const isLook = form.face === base.face && form.color === base.color;
  return {
    ...form,
    ...(isLook ? { face: base.before.face, color: base.before.color } : {}),
    name: form.name === base.name ? base.before.name : form.name,
    purpose: form.purpose === base.purpose ? base.before.purpose : form.purpose,
    skills: form.skills.filter((name) => !base.skills.includes(name)),
    base: null,
  };
}

/** A yes to full access is for the agent it was given to. */
export const withoutFullAccess = (form: NewAgent): NewAgent => (form.permission === 'full' ? { ...form, permission: null } : form);

/** Whether the form holds something of the user that only the folded part of the page shows. */
export const hasMore = ({ permission, instructions, skills, base }: NewAgent): boolean =>
  permission !== null || instructions.trim() !== '' || skills.some((name) => !base?.skills.includes(name));

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const cut = (text: string, length: number): string => [...text].slice(0, length).join('').trim();

/** The name people read: what was typed, else that of the face, `Sowa 2` when it is taken. */
export function displayNameOf(typed: string, faceName: string, taken: readonly string[]): string {
  const own = cut(oneLine(typed), MAX_DISPLAY_NAME);
  if (own) return own;
  let free = faceName;
  for (let n = 2; taken.includes(free); n++) free = `${faceName} ${n}`;
  return free;
}

/** Letters that are no other letter with a mark. */
const LETTERS: Readonly<Record<string, string>> = { ł: 'l', đ: 'd', ð: 'd', ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe', þ: 'th', ı: 'i' };
/** Windows keeps these names for its devices. */
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;
const MAX_FILE_NAME = 64;

/** A name people read as small letters, digits and hyphens: `Łódź: przegląd!` is `lodz-przeglad`. Empty when it has none of them. */
export function plainName(name: string): string {
  const plain = name.toLowerCase().replace(/[łđðøßæœþı]/g, (letter) => LETTERS[letter]).normalize('NFD').replace(/\p{M}/gu, '');
  return plain.replace(/[^a-z0-9]+/g, '-').slice(0, MAX_FILE_NAME).replace(/^-+|-+$/g, '');
}

/** The name of the file for the name people read, one that is not `taken`. `kind`: the word for one without a usable letter. */
export function fileNameOf(name: string, taken: readonly string[], kind = 'agent'): string {
  const words = plainName(name) || kind;
  const file = DEVICE.test(words) ? `${kind}-${words}` : words;
  return taken.includes(file) ? copyName(file, taken) : file;
}

/** The name of the folder of a skill for what the user typed: only one without a usable letter gets a word of ours, and that one is free. Empty while nothing is typed. */
export const skillNameOf = (typed: string, taken: readonly string[]): string =>
  (typed.trim() === '' ? '' : fileNameOf(typed, plainName(typed) === '' ? taken : [], 'skill'));

const MAX_DESCRIPTION = 1024;

export interface AgentParts {
  fileName: string;
  displayName: string;
  /** Of an agent the user chose no model for. */
  provider: ProviderId;
  /** The ready agent of `form.base`. */
  item?: StarterAgent;
  language: Language;
}

/** The definition to write. */
export function newAgentDefinition(form: NewAgent, { fileName, displayName, provider, item, language }: AgentParts): AgentDefinition {
  const purpose = form.purpose.trim();
  const own = form.instructions.trim();
  // Without words of the user it is the ready agent as it is.
  const isChanged = item !== undefined && purpose !== '' && purpose !== form.base?.purpose;
  const instructions = item
    ? [item.instructions, ...(isChanged ? [translate(language, 'Od użytkownika: {text}', { text: purpose })] : []), ...(own ? [own] : [])].join('\n\n')
    : own || purpose;
  const chosen = form.model ?? { provider, model: null, effort: null };
  const def = definitionFromForm({
    ...withModel(formFromEntry(null, { provider: chosen.provider, permission: 'ask' }), chosen.model ?? ''),
    name: fileName,
    displayName,
    description: item && !isChanged ? item.description : cut(oneLine(purpose), MAX_DESCRIPTION) || displayName,
    title: item && !isChanged ? translate(language, item.job) : '',
    starters: item ? item.starters.map((text) => translate(language, text)).join('\n') : '',
    instructions,
    skills: [...form.skills],
    icon: form.face,
    color: form.color,
  }, null);
  // Its texts follow the language of the app as long as they are these.
  const from = item?.id ?? (oneLine(form.name) ? undefined : 'face');
  return { ...def, unimux: { ...def.unimux!, effort: chosen.effort, permission: form.permission, ...(from !== undefined && { from }) } };
}
