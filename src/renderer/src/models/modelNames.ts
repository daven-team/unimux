/** The names of models and efforts: one place, so the picker, the facts of an answer, the cost lines and the tables say the same. */
import type { ModelInfo } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import { isFreeModelId, type ProviderId } from '../../../shared/providers';
import { tr } from '../i18n';

type NamedModel = Pick<ModelInfo, 'id' | 'label' | 'group' | 'free'>;

export interface ModelLook {
  name: string;
  /** Whose model it is, where a provider sells those of several houses. */
  house: string | null;
  /** It costs nothing, as far as that is certain: a price of 0 only means that nobody knows it. */
  isFree: boolean;
}

const HOUSES: Readonly<Record<string, string>> = {
  anthropic: 'Anthropic', deepseek: 'DeepSeek', google: 'Google', 'google-vertex': 'Google Vertex', groq: 'Groq', 'github-copilot': 'GitHub Copilot', mistral: 'Mistral', openai: 'OpenAI',
  'openai-codex': 'OpenAI Codex', opencode: 'OpenCode', openrouter: 'OpenRouter', xai: 'xAI', zai: 'Z.ai',
};

const houseName = (house: string): string => HOUSES[house.toLowerCase()] ?? house;
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** `opus`, `opus[1m]`: the names Claude Code itself moves to a newer model. */
const ALIAS = /^(opus|sonnet|haiku|fable)(\[1m\])?$/;
const DATED = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-(?:\d{8}|latest))?(\[1m\])?$/;
/** The order of the names before Claude 4. */
const OLDER = /^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)(?:-(?:\d{8}|latest))?(\[1m\])?$/;

/** `gpt-6.2-sol` as people write it, "GPT-6.2 Sol"; null for a name of another kind. */
function gptName(name: string): string | null {
  const parts = /^gpt-(\d[\d.]*[a-z]?)((?:-[a-z]+)*)$/i.exec(name);
  return parts && [`GPT-${parts[1]}`, ...parts[2].split('-').filter(Boolean).map(capital)].join(' ');
}

/** The family and the version of one of Claude's own names. */
function claudeParts(id: string): { family: string; version: string; isLong: boolean } | null {
  const alias = ALIAS.exec(id);
  if (alias) return { family: alias[1], version: '', isLong: !!alias[2] };
  const dated = DATED.exec(id);
  if (dated) return { family: dated[1], version: [dated[2], dated[3]].filter(Boolean).join('.'), isLong: !!dated[4] };
  const older = OLDER.exec(id);
  return older ? { family: older[3], version: [older[1], older[2]].filter(Boolean).join('.'), isLong: !!older[4] } : null;
}

/** Whether two of Claude's names are of one family: `opus` runs as `claude-opus-5-6`. */
export function isSameFamily(a: string, b: string): boolean {
  const one = claudeParts(a);
  return one !== null && one.family === claudeParts(b)?.family;
}

/** `opus` as the session runs it, `claude-opus-5-6`: the alias itself tells no version. Any other id stays as it is. */
export function withVersion(id: string, reported: string | null): string {
  const alias = ALIAS.exec(id);
  if (!alias || reported === null || ALIAS.test(reported) || !isSameFamily(id, reported)) return id;
  return reported.replace(/\[1m\]$/, '') + (alias[2] ?? '');
}

/** The name without how much the model can hold, for a place with room for a word. */
export function shortModelName(name: string): string {
  const size = tr('{name}, kontekst 1M', { name: '' });
  return name.endsWith(size) ? name.slice(0, -size.length) : name;
}

export function modelLook(provider: ProviderId, { id, label = id, group, free }: Partial<NamedModel> & { id: string }): ModelLook {
  const isFree = free ?? isFreeModelId(id);
  const claude = provider === 'claude' ? claudeParts(id) : null;
  if (claude) {
    // The program may know the version behind an alias, and then its label says it.
    const isTold = claude.version === '' && /\d/.test(label.replace(/1m/i, '')) && label !== id;
    const name = isTold ? label.replace(/\s*[([]1m[^)\]]*[)\]]/i, '').replace(/^Claude\s+/, '') : [capital(claude.family), claude.version].filter(Boolean).join(' ');
    return { name: claude.isLong ? tr('{name}, kontekst 1M', { name }) : name, house: null, isFree };
  }
  let name = label.trim() || id;
  let house = group ?? null;
  // "OpenCode/DeepSeek V4.1 Flash" of `opencode/deepseek-v4.1-flash`: the house stands before the name.
  const slash = name.indexOf('/');
  if (name !== id && slash > 0 && id.toLowerCase().startsWith(`${name.slice(0, slash).toLowerCase().replace(/\s+/g, '-')}/`)) {
    house ??= name.slice(0, slash);
    name = name.slice(slash + 1).trim();
  }
  // "Big Model (openrouter)" of `openrouter/big-model`: it stands behind it.
  const behind = /^(.+?)\s+\(([^()]+)\)$/.exec(name);
  if (behind && id.toLowerCase().startsWith(`${behind[2].toLowerCase()}/`)) {
    house ??= behind[2];
    name = behind[1];
  }
  if (isFree) name = name.replace(/\s+\(?free\)?$/i, '') || name;
  return { name: gptName(name) ?? name, house: house && houseName(house), isFree };
}

/** The labels the providers gave their models, by provider and id: an answer names only the id of its model. */
const told = new Map<ProviderId, ReadonlyMap<string, ModelInfo>>();

export const rememberModels = (provider: ProviderId, models: readonly ModelInfo[]): void => {
  if (models.length > 0) told.set(provider, new Map(models.map((m) => [m.id, m])));
};

/** By list the houses that sell a model of the same name; a list never changes, a new one takes its place. */
const sellers = new WeakMap<ReadonlyMap<string, ModelInfo>, ReadonlyMap<string, ReadonlySet<string | null>>>();

function sellersOf(provider: ProviderId, models: ReadonlyMap<string, ModelInfo>): ReadonlyMap<string, ReadonlySet<string | null>> {
  const known = sellers.get(models);
  if (known) return known;
  const all = new Map<string, Set<string | null>>();
  for (const model of models.values()) {
    const { name, house } = modelLook(provider, model);
    all.set(name, (all.get(name) ?? new Set()).add(house));
  }
  sellers.set(models, all);
  return all;
}

/**
 * The name of a model wherever one stands alone. Without a label the one its provider gave it in this run, else its id. It says
 * what a row of the picker shows beside the name: that the model is free, and whose it is when several houses sell one of that name.
 */
export function modelName(provider: ProviderId, id: string, label?: string): string {
  const models = told.get(provider);
  const known = models?.get(id);
  const { name, house, isFree } = modelLook(provider, label === undefined ? known ?? { id } : { ...known, id, label });
  const isShared = house !== null && models !== undefined && (sellersOf(provider, models).get(name)?.size ?? 0) > 1;
  return [name, isShared && house, isFree && tr('Darmowy')].filter(Boolean).join(' \u00B7 ');
}

/** The name of a model whose provider nobody noted (the tables of the usage, an answer, a cell). */
export function modelNameOf(id: string): string {
  if (claudeParts(id)) return modelName('claude', id);
  for (const [provider, models] of told) if (models.has(id)) return modelName(provider, id);
  // Behind its house, with a point in its version or a date: `anthropic/claude-sonnet-5.5`, `gpt-5.5-20260901`.
  const own = id.slice(id.lastIndexOf('/') + 1).replace(/-(?:\d{8}|latest)$/, '');
  const dashed = own.replace(/(\d)\.(\d)/, '$1-$2');
  return claudeParts(dashed) ? modelName('claude', dashed) : gptName(own) ?? (own || id);
}

const EFFORTS: Readonly<Record<string, MessageKey>> = {
  none: 'Bez namysłu', off: 'Bez namysłu', minimal: 'Minimalny', low: 'Niski', medium: 'Średni', high: 'Wysoki', xhigh: 'Bardzo wysoki', max: 'Maksymalny', ultra: 'Ultra',
};

/** The name of an effort; one nobody knows here as its provider calls it. */
export const effortName = (effort: string): string => (Object.hasOwn(EFFORTS, effort) ? tr(EFFORTS[effort]) : effort);
