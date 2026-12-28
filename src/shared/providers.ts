// Provider ids and the per-provider settings (1.3.0, plan 04): which ids exist, their display names, the normalizer of
// `settings.providers` (its Rust twin is unimux-state `normalize::providers`; the normalize goldens keep both byte-equal),
// the env names a provider's env list may never set, and the shared types of the `providers:` IPC domain. Pure, no I/O.
import { PROVIDER_REGISTRY, PROVIDER_SIGN_IN, isBuiltinProviderId, type BuiltinProviderId, type ProviderSignInMethod, type ProviderUiDescriptor } from './providers.gen';
import type { InstallOption, InstallStartResult } from './cliInstall';
import type { MessageKey } from './i18n';

/** A built-in registry id, `custom-<slug>` (settings.customProviders) or `endpoint-<slug>` (settings.endpoints). */
export type ProviderId = string;

export interface ProviderPrefs {
  /** Absent = the registry default (`defaultEnabled` and detected; custom providers and endpoints: on). */
  enabled?: boolean;
  /** Who updates the CLI; absent = the registry's `updatesByDefault`. */
  updatesBy?: 'cli' | 'unimux';
  defaultModel?: string;
  /** The effort of new chats with the default model. */
  defaultEffort?: string;
  hiddenModels?: string[];
  /** The executable to run instead of the detected one. */
  binaryPath?: string;
  /** Extra environment of the provider's cells (no secrets: those live in the vault). */
  env?: { name: string; value: string }[];
}

export interface CustomProvider {
  id: `custom-${string}`;
  name: string;
  command: string;
  args: string[];
  env: { name: string; value: string }[];
  mode: 'cli' | 'acp' | 'both';
  loginCommand?: string;
}

export interface EndpointProvider {
  id: `endpoint-${string}`;
  name: string;
  baseUrl: string;
  api: 'openai' | 'anthropic';
  model: string;
  runsIn: 'opencode';
  secretEnv: string[];
}

export type ProviderStatusKind = 'connected' | 'connecting' | 'signInNeeded' | 'notInstalled' | 'updateAvailable' | 'updateRequired' | 'disabled' | 'error';

export interface BlockEntry { provider: string; versions: string; reason: string; since: string }

export interface LatestVersion { version: string | null; checkedAt: number; source: string }

export interface ProviderView {
  id: ProviderId;
  displayName: string;
  status: ProviderStatusKind;
  version?: string;
  latest?: string;
  /** `latest` is newer than the installed version, whatever the status says first; absent when it is not. */
  newer?: boolean;
  blocked?: BlockEntry;
  enabled: boolean;
  signedIn: boolean | null;
  agentReady: boolean;
  installMethods: InstallOption[];
  /** The cells of this provider that run and its Agent mode sessions that work now (an idle one gives way by itself). */
  runningSessions: number;
  /** The sessions of every provider that runs the same program (OpenCode and its endpoints); absent when no other one runs. */
  programSessions?: number;
  /** unimux can update the program; absent when it cannot. */
  updatable?: boolean;
}

/** An update of "Zaktualizuj wszystkie" that was queued but could not start (`running`: sessions hold the program). */
export interface ProviderUpdateSkip { id: ProviderId; error: 'running' | 'unavailable' | 'spawn' | 'invalid' }

export type ProviderSignInStart = { ok: true; sessionId: string; ptyId?: string; headless?: boolean } | { ok: false; error: string };

export interface ProviderSignInState {
  sessionId: string;
  provider: ProviderId;
  phase: 'running' | 'browserOpened' | 'done' | 'failed' | 'timeout';
  message?: string;
}

export interface ProvidersApi {
  list(): Promise<ProviderView[]>;
  /** What is known now. `force`: looked up first; one whose `checkedAt` is older than the call could not be looked up. */
  latest(id?: ProviderId, force?: boolean): Promise<Record<ProviderId, LatestVersion>>;
  update(id: ProviderId): Promise<InstallStartResult>;
  updateAll(): Promise<{ queued: ProviderId[]; skipped: ProviderId[] }>;
  signIn(id: ProviderId, methodIndex: number): Promise<ProviderSignInStart>;
  cancelSignIn(sessionId: string): void;
  signOut(id: ProviderId): Promise<{ ok: boolean; error?: string }>;
  setSecret(id: ProviderId, name: string, value: string | null): Promise<{ ok: boolean; error?: 'reserved' | 'vault' }>;
  secretNames(id: ProviderId): Promise<string[]>;
  diagnostics(id: ProviderId): Promise<string>;
  blocklist(): Promise<BlockEntry[]>;
  /** The built-in providers whose program lies on this disk, on or off; nothing is started to find out. */
  onDisk(): Promise<ProviderId[]>;
}

// ── ids and names ────────────────────────────────────────────────────────────

const descriptorOf = (id: ProviderId): ProviderUiDescriptor | undefined => PROVIDER_REGISTRY.find((d) => d.id === id);
export const isCustomOrEndpointKey = (id: string): boolean => id.startsWith('custom-') || id.startsWith('endpoint-');

/** A built-in id, or a custom provider or endpoint id that is in `customs`. `shell` is no provider. */
export function isProviderId(value: unknown, customs?: readonly { id: string }[]): value is ProviderId {
  if (isBuiltinProviderId(value)) return true;
  return typeof value === 'string' && (customs ?? []).some((c) => c.id === value);
}

/** What `providerDisplayName` reads from the settings (the custom providers and endpoints with their names). */
export interface ProviderNameSource {
  customProviders?: readonly { id: string; name: string }[];
  endpoints?: readonly { id: string; name: string }[];
}

/** The registry name of a built-in, the user's name of a custom provider or endpoint, else the id itself. */
export function providerDisplayName(id: ProviderId, settings: ProviderNameSource): string {
  const builtin = descriptorOf(id);
  if (builtin) return builtin.displayName;
  const own = [...(settings.customProviders ?? []), ...(settings.endpoints ?? [])].find((c) => c.id === id);
  return own && own.name ? own.name : id;
}

/** The program a provider runs, as the install card and the install window name it. */
export interface ProviderProgram {
  name: string;
  command: string;
  /** The built-in provider whose installer and documentation apply; null for the user's own command (nothing to install). */
  vendor: BuiltinProviderId | null;
}

/** An endpoint runs the program of `runsIn`; a custom provider the user's own command; an unknown id names itself. */
export function providerProgram(id: ProviderId, settings: { customProviders?: readonly CustomProvider[]; endpoints?: readonly EndpointProvider[] }): ProviderProgram {
  const d = descriptorOf(settings.endpoints?.find((e) => e.id === id)?.runsIn ?? id);
  if (d) return { name: d.displayName, command: d.cliName, vendor: d.id };
  const custom = settings.customProviders?.find((c) => c.id === id);
  return { name: custom?.name || id, command: custom?.command ?? id, vendor: null };
}

/**
 * The ways to sign in to a provider, by the index `providers.signIn` takes: the registry's, or the login command of a custom
 * provider. Empty for an endpoint (its key is a part of its environment) and for a command without a login.
 */
export function providerSignInMethods(id: ProviderId, customs?: readonly CustomProvider[]): readonly ProviderSignInMethod[] {
  if (isBuiltinProviderId(id)) return PROVIDER_SIGN_IN[id];
  const login = customs?.find((c) => c.id === id)?.loginCommand;
  return login ? [{ kind: 'terminal', command: login, hint: null, keyEnv: null }] : [];
}

/** Whether a provider answers without an account: it has models that cost nothing. Its sign-in is an offer, never a condition. */
export const worksWithoutAccount = (id: ProviderId): boolean => (descriptorOf(id)?.freeModels.length ?? 0) > 0;

/** Whether the id alone tells that a model costs nothing. */
export const isFreeModelId = (id: string): boolean => PROVIDER_REGISTRY.some(({ freeModels }) => freeModels.some((known) => {
  const [start, end] = known.split('*');
  return end === undefined ? id === known : id.length > start.length + end.length && id.startsWith(start) && id.endsWith(end);
}));

/** `prefs.enabled`, else the registry default: `defaultEnabled` and detected; custom providers and endpoints are on. */
export function providerEnabled(id: ProviderId, prefs: ProviderPrefs | undefined, detected: boolean): boolean {
  if (typeof prefs?.enabled === 'boolean') return prefs.enabled;
  const d = descriptorOf(id);
  if (d) return d.defaultEnabled && detected;
  return isCustomOrEndpointKey(id);
}

/** Who updates the provider's CLI: the user's choice, else the registry default, else unimux. */
export function updatesByOf(id: ProviderId, prefs: ProviderPrefs | undefined): 'cli' | 'unimux' {
  return prefs?.updatesBy ?? descriptorOf(id)?.updatesByDefault ?? 'unimux';
}

// ── reserved env names ───────────────────────────────────────────────────────

/** Names an env list never sets: unimux owns them (PATH, the home folders, Node options). */
export const RESERVED_ENV_NAMES: readonly string[] = ['PATH', 'HOME', 'USERPROFILE', 'NODE_OPTIONS'];

/** `accountHomeEnv` of registry.json (the account switcher sets it); test/providers.test.ts checks it against the registry. */
export const ACCOUNT_HOME_ENV: Readonly<Partial<Record<BuiltinProviderId, string>>> = {
  claude: 'CLAUDE_CONFIG_DIR',
  codex: 'CODEX_HOME',
  grok: 'GROK_HOME',
  antigravity: 'GEMINI_HOME',
};

/** A reserved name, or the provider's account home variable; compared upper-cased (Windows names ignore case). */
export function isReservedEnvName(name: string, id: ProviderId): boolean {
  const upper = name.toUpperCase();
  if (RESERVED_ENV_NAMES.includes(upper)) return true;
  const home = isBuiltinProviderId(id) ? ACCOUNT_HOME_ENV[id] : undefined;
  return home !== undefined && home.toUpperCase() === upper;
}

// ── settings.providers ───────────────────────────────────────────────────────

const PROVIDER_KEY = /^[a-z][a-z0-9-]{0,47}$/;
const MODEL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
/** A model of a chat: with the size of its context in brackets too (`opus[1m]`), which 1.2.8 refuses for cells. */
const CHAT_MODEL = /^(?=.{1,128}$)[a-zA-Z0-9][a-zA-Z0-9._:/-]*(?:\[[a-z0-9]+\])?$/;
/** It reaches a command line and may come from the file of a project. */
const EFFORT = /^[a-z][a-z0-9_-]{0,31}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const MAX_HIDDEN_MODELS = 200;
const MAX_ENV = 64;
export const MAX_ENV_VALUE = 8192;
const MAX_BINARY_PATH = 1024;

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isEnvName = (v: string): boolean => ENV_NAME.test(v);
export const isProviderKey = (v: unknown): v is ProviderId => typeof v === 'string' && PROVIDER_KEY.test(v);
export const isChatModel = (v: unknown): v is string => typeof v === 'string' && CHAT_MODEL.test(v);
export const isEffort = (v: unknown): v is string => typeof v === 'string' && EFFORT.test(v);

function normalizePrefs(id: string, raw: Record<string, unknown>): ProviderPrefs {
  const out: ProviderPrefs = {};
  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
  if (raw.updatesBy === 'cli' || raw.updatesBy === 'unimux') out.updatesBy = raw.updatesBy;
  if (isChatModel(raw.defaultModel)) out.defaultModel = raw.defaultModel;
  if (isEffort(raw.defaultEffort)) out.defaultEffort = raw.defaultEffort;
  if (Array.isArray(raw.hiddenModels)) {
    const hidden = [...new Set(raw.hiddenModels.filter(isChatModel))].slice(0, MAX_HIDDEN_MODELS);
    if (hidden.length) out.hiddenModels = hidden;
  }
  if (typeof raw.binaryPath === 'string') {
    const path = raw.binaryPath.trim();
    if (path.length >= 1 && path.length <= MAX_BINARY_PATH) out.binaryPath = path;
  }
  if (Array.isArray(raw.env)) {
    const list = normalizeEnvList(raw.env, id);
    if (list.length) out.env = list;
  }
  return out;
}

/** An env list of `id`: valid names, values of at most 8192 units, no reserved name; the last value of a repeated name wins
 *  and the name keeps its first place; at most 64. */
function normalizeEnvList(items: unknown[], id: ProviderId): { name: string; value: string }[] {
  const env = new Map<string, string>();
  for (const item of items) {
    if (!isPlainObject(item) || typeof item.name !== 'string' || typeof item.value !== 'string') continue;
    if (!ENV_NAME.test(item.name) || item.value.length > MAX_ENV_VALUE || isReservedEnvName(item.name, id)) continue;
    env.set(item.name, item.value);
  }
  return [...env].slice(0, MAX_ENV).map(([name, value]) => ({ name, value }));
}

/**
 * `settings.providers`: undefined unless a plain object. Keys must look like provider ids; `custom-*` and `endpoint-*` keys
 * survive only while their custom provider or endpoint exists (`customs`: the normalized lists, so a dropped item takes its
 * settings along at once); other unknown keys stay (a newer build's provider).
 * Each entry keeps only the fields it can trust; an entry that is not an object is dropped.
 */
export function normalizeProviderPrefsMap(v: unknown, customs: readonly { id: string }[]): Record<ProviderId, ProviderPrefs> | undefined {
  if (!isPlainObject(v)) return undefined;
  const out: Record<ProviderId, ProviderPrefs> = {};
  for (const key of Object.keys(v)) {
    if (!PROVIDER_KEY.test(key)) continue;
    if (isCustomOrEndpointKey(key) && !customs.some((c) => c.id === key)) continue;
    const entry = v[key];
    if (!isPlainObject(entry)) continue;
    out[key] = normalizePrefs(key, entry);
  }
  return out;
}

// ── settings.customProviders, settings.endpoints, settings.defaultProvider ──

const CUSTOM_ID = /^custom-[a-z0-9-]{1,40}$/;
const ENDPOINT_ID = /^endpoint-[a-z0-9-]{1,40}$/;
/** http or https, a host part, no white space. */
const BASE_URL = /^https?:\/\/[^\s/?#]+(?:[/?#]\S*)?$/;
const MAX_CUSTOMS = 50;
const MAX_NAME = 80;
const MAX_COMMAND = 1024;
const MAX_ARGS = 64;
const MAX_ARG = 1024;
const MAX_BASE_URL = 2048;
const MAX_SECRET_ENV = 8;

/** A string trimmed to 1..max UTF-16 units, else undefined. */
function trimmedText(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t.length >= 1 && t.length <= max ? t : undefined;
}

/** Keeps the items `one` accepts, the first of a repeated id, at most 50. */
function normalizeCustomList<T extends { id: string }>(v: unknown, one: (raw: Record<string, unknown>) => T | undefined): T[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: T[] = [];
  for (const raw of v) {
    if (out.length >= MAX_CUSTOMS) break;
    if (!isPlainObject(raw)) continue;
    const item = one(raw);
    if (item && !out.some((o) => o.id === item.id)) out.push(item);
  }
  return out;
}

/**
 * `settings.customProviders`: undefined unless an array. An item needs a `custom-<slug>` id, a name (trimmed, 1..80) and a
 * command (trimmed, 1..1024); args keep their strings of at most 1024 units (at most 64); env follows the prefs env rules;
 * mode is `cli` unless `acp` or `both`; loginCommand (trimmed, at most 1024) only when not empty. At most 50; a repeated id
 * keeps the first.
 */
export function normalizeCustomProviders(v: unknown): CustomProvider[] | undefined {
  return normalizeCustomList<CustomProvider>(v, (raw) => {
    const id = typeof raw.id === 'string' && CUSTOM_ID.test(raw.id) ? (raw.id as CustomProvider['id']) : undefined;
    const name = trimmedText(raw.name, MAX_NAME);
    const command = trimmedText(raw.command, MAX_COMMAND);
    if (!id || !name || !command) return undefined;
    const args = (Array.isArray(raw.args) ? raw.args : []).filter((a): a is string => typeof a === 'string' && a.length <= MAX_ARG).slice(0, MAX_ARGS);
    const env = Array.isArray(raw.env) ? normalizeEnvList(raw.env, id) : [];
    const mode = raw.mode === 'acp' || raw.mode === 'both' ? raw.mode : 'cli';
    const out: CustomProvider = { id, name, command, args, env, mode };
    const login = trimmedText(raw.loginCommand, MAX_COMMAND);
    if (login) out.loginCommand = login;
    return out;
  });
}

/**
 * `settings.endpoints`: undefined unless an array. An item needs an `endpoint-<slug>` id, a name (trimmed, 1..80), an http
 * or https base URL (trimmed, at most 2048), `api` `openai` or `anthropic` and a valid model (trimmed); `runsIn` is always
 * `opencode`; secretEnv keeps valid, not reserved env names once (at most 8). At most 50; a repeated id keeps the first.
 */
export function normalizeEndpoints(v: unknown): EndpointProvider[] | undefined {
  return normalizeCustomList<EndpointProvider>(v, (raw) => {
    const id = typeof raw.id === 'string' && ENDPOINT_ID.test(raw.id) ? (raw.id as EndpointProvider['id']) : undefined;
    const name = trimmedText(raw.name, MAX_NAME);
    const baseUrl = trimmedText(raw.baseUrl, MAX_BASE_URL);
    const model = normalizeDefaultModel(raw.model);
    const api = raw.api === 'openai' || raw.api === 'anthropic' ? raw.api : undefined;
    if (!id || !name || !baseUrl || !BASE_URL.test(baseUrl) || !model || !api) return undefined;
    const secretEnv: string[] = [];
    for (const n of Array.isArray(raw.secretEnv) ? raw.secretEnv : []) {
      if (secretEnv.length >= MAX_SECRET_ENV) break;
      if (typeof n === 'string' && ENV_NAME.test(n) && !isReservedEnvName(n, id) && !secretEnv.includes(n)) secretEnv.push(n);
    }
    return { id, name, baseUrl, api, model, runsIn: 'opencode', secretEnv };
  });
}

/** `settings.defaultProvider`: a string that looks like a provider id (unknown ids too, for a newer build), else undefined. */
export function normalizeDefaultProvider(v: unknown): ProviderId | undefined {
  return typeof v === 'string' && PROVIDER_KEY.test(v) ? v : undefined;
}

/** `settings.defaultModel` (and an endpoint's model): trimmed and a valid model name, else undefined. */
export function normalizeDefaultModel(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return MODEL_NAME.test(t) ? t : undefined;
}

/** A base URL `normalizeEndpoints` keeps. */
export const isEndpointUrl = (v: string): boolean => v.trim().length <= MAX_BASE_URL && BASE_URL.test(v.trim());

/** Longest slug of a custom provider or endpoint id (CUSTOM_ID, ENDPOINT_ID), and longest whole id (PROVIDER_KEY). */
const MAX_SLUG = 40;
const MAX_PROVIDER_ID = 48;

/** A free id for a new custom provider or endpoint: a slug of its name, with `-2`, `-3` ... while it is in `taken`. */
export function newOwnProviderId<P extends 'custom-' | 'endpoint-'>(prefix: P, name: string, taken: readonly string[]): `${P}${string}` {
  const max = Math.min(MAX_SLUG, MAX_PROVIDER_ID - prefix.length);
  const ascii = name.toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const slug = ascii.replace(/[^a-z0-9]+/g, '-').slice(0, max).replace(/^-+|-+$/g, '') || '1';
  let id: `${P}${string}` = `${prefix}${slug}`;
  for (let n = 2; taken.includes(id); n++) id = `${prefix}${slug.slice(0, max - `-${n}`.length)}-${n}`;
  return id;
}

/** An absolute path of a program on this system, as `settings.providers[id].binaryPath` needs it. */
export function isAbsoluteProgramPath(path: string, platform: string): boolean {
  return path.length <= MAX_BINARY_PATH && (platform === 'win32' ? /^(?:[A-Za-z]:\\|\\\\)/ : /^\//).test(path);
}

/** What `defaultProfileId` reads from the state. */
export interface DefaultProfileSource {
  profiles: readonly { id: string; cli: string }[];
  settings: { defaultProvider?: ProviderId; lastProfileId: string; providers?: Record<ProviderId, ProviderPrefs> };
}

/**
 * The profile new grids start with: the first profile of `settings.defaultProvider` while that provider is enabled (Claude
 * and Codex count as detected), else `settings.lastProfileId` when that profile exists, else the first profile.
 */
export function defaultProfileId(state: DefaultProfileSource): string {
  const { defaultProvider, lastProfileId, providers } = state.settings;
  if (defaultProvider) {
    const detected = defaultProvider === 'claude' || defaultProvider === 'codex';
    const profile = state.profiles.find((p) => p.cli === defaultProvider);
    if (profile && providerEnabled(defaultProvider, providers?.[defaultProvider], detected)) return profile.id;
  }
  if (state.profiles.some((p) => p.id === lastProfileId)) return lastProfileId;
  return state.profiles[0]?.id ?? lastProfileId;
}

// ── the Providers page ───────────────────────────────────────────────────────

/** The words of a state, the same in the list and on the page of a provider (Polish keys). */
export const STATUS_LABEL_KEYS: Readonly<Record<ProviderStatusKind, MessageKey>> = {
  connected: 'Połączony',
  connecting: 'Sprawdzam…',
  signInNeeded: 'Nie zalogowano',
  notInstalled: 'Nie zainstalowano',
  updateAvailable: 'Dostępna aktualizacja',
  updateRequired: 'Wymagana aktualizacja',
  disabled: 'Wyłączony',
  error: 'Błąd',
};

/** The secret that holds the API key of a provider: only where its program takes one; null for Codex, which has its key in its own sign-in. */
export function apiKeyName(id: ProviderId, endpoints?: readonly EndpointProvider[]): string | null {
  if (id === 'claude') return 'ANTHROPIC_API_KEY';
  if (isBuiltinProviderId(id)) return PROVIDER_SIGN_IN[id].find((method) => method.kind === 'apiKey')?.keyEnv ?? null;
  return endpoints?.find((endpoint) => endpoint.id === id)?.secretEnv[0] ?? null;
}

/** An update waits: a newer version, or one the app needs (the installed one is blocked). */
export const hasUpdate = (view: ProviderView): boolean => view.status === 'updateAvailable' || view.status === 'updateRequired';

/**
 * The two parts of the page, each in the order of `views`: the providers in use (also one whose program is gone), and those that
 * can be added, the ones already on this disk (`onDisk`) and the user's own first. `query` keeps those to add whose name or id has it.
 */
export function groupProviders(views: readonly ProviderView[], onDisk: readonly ProviderId[] = [], query = ''): { inUse: ProviderView[]; toAdd: ProviderView[] } {
  const wanted = query.trim().toLowerCase();
  const isHere = ({ id }: ProviderView) => onDisk.includes(id) || isCustomOrEndpointKey(id);
  const toAdd = views.filter((view) => !view.enabled && (view.displayName.toLowerCase().includes(wanted) || view.id.includes(wanted)));
  return { inUse: views.filter((view) => view.enabled), toAdd: [...toAdd.filter(isHere), ...toAdd.filter((view) => !isHere(view))] };
}

/**
 * The rows with the on/off choices of the settings on top, so a switch answers at once instead of after the next list: a
 * provider just turned off reads as disabled, one just turned on as connecting until the app has checked it.
 */
export function withProviderChoices(views: readonly ProviderView[], prefs: Readonly<Record<ProviderId, ProviderPrefs>> | undefined): ProviderView[] {
  return views.map((view) => {
    const enabled = prefs?.[view.id]?.enabled;
    if (enabled === undefined || enabled === view.enabled) return view;
    if (!enabled) return { ...view, enabled, status: 'disabled' };
    return { ...view, enabled, status: view.status === 'disabled' ? 'connecting' : view.status };
  });
}
