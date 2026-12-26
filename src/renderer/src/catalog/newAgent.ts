/** What the page of a new agent holds, and how it becomes the agent. Nothing in it is mandatory. */
import { FACE_IDS, type FaceId } from '../../../shared/agentFaces';
import { MAX_DISPLAY_NAME } from '../../../shared/agentNames';
import type { AgentDefinition } from '../../../shared/catalog';
import type { ModelChoice, PermissionLevel } from '../../../shared/chat';
import { translate } from '../../../shared/i18n';
import type { Language } from '../../../shared/languages';
import type { ProviderId } from '../../../shared/providers';
import type { AgentSummary } from '../agent/agentDirectory';
import type { StarterAgent } from '../starterGallery/types';
import { FACE_COLORS } from '../theme/tokens';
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
  /** The ready agent it is made from, and what that filled in. */
  base: { id: string; name: string; purpose: string; skills: readonly string[]; face: FaceId; color: string } | null;
}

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

/** The form with what a ready agent brings; it takes the place of what another one brought. */
export function withBase(form: NewAgent, item: StarterAgent, language: Language): NewAgent {
  const brought = { id: item.id, name: translate(language, item.title), purpose: translate(language, item.job), skills: item.skills, face: item.face, color: item.color };
  const own = withoutBase(form, form);
  return { ...own, ...pickBrought(brought), skills: [...new Set([...own.skills, ...item.skills])], base: brought };
}

const pickBrought = ({ name, purpose, face, color }: NonNullable<NewAgent['base']>): Pick<NewAgent, 'name' | 'purpose' | 'face' | 'color'> => ({ name, purpose, face, color });

/** The form without what the ready agent filled in; what the user wrote over it stays. */
export function withoutBase(form: NewAgent, look: Pick<NewAgent, 'face' | 'color'>): NewAgent {
  const { base } = form;
  if (!base) return form;
  const isLook = form.face === base.face && form.color === base.color;
  return {
    ...form,
    ...(isLook ? { face: look.face, color: look.color } : {}),
    name: form.name === base.name ? '' : form.name,
    purpose: form.purpose === base.purpose ? '' : form.purpose,
    skills: form.skills.filter((name) => !base.skills.includes(name)),
    base: null,
  };
}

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

/** The name of the file for the name people read, one no agent has yet: `Łódź: przegląd!` is `lodz-przeglad`. */
export function fileNameOf(name: string, taken: readonly string[]): string {
  const plain = name.toLowerCase().replace(/[łđðøßæœþı]/g, (letter) => LETTERS[letter]).normalize('NFD').replace(/\p{M}/gu, '');
  const words = plain.replace(/[^a-z0-9]+/g, '-').slice(0, MAX_FILE_NAME).replace(/^-+|-+$/g, '') || 'agent';
  const file = DEVICE.test(words) ? `agent-${words}` : words;
  return taken.includes(file) ? copyName(file, taken) : file;
}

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
  return { ...def, unimux: { ...def.unimux!, effort: chosen.effort, permission: form.permission ?? (item ? 'ask' : null) } };
}
