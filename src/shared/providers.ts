// Provider ids and the per-provider settings (1.3.0, plan 04): which ids exist, their display names, the normalizer of
// `settings.providers` (its Rust twin is unimux-state `normalize::providers`; the normalize goldens keep both byte-equal),
// the env names a provider's env list may never set, and the shared types of the `providers:` IPC domain. Pure, no I/O.
import { PROVIDER_REGISTRY, isBuiltinProviderId, type BuiltinProviderId, type ProviderUiDescriptor } from './providers.gen';
import type { InstallOption, InstallStartResult } from './cliInstall';

/** A built-in registry id, `custom-<slug>` (settings.customProviders) or `endpoint-<slug>` (settings.endpoints). */
export type ProviderId = string;

export interface ProviderPrefs {
  /** Absent = the registry default (`defaultEnabled` and detected; custom providers and endpoints: on). */
  enabled?: boolean;
  /** Who updates the CLI; absent = the registry's `updatesByDefault`. */
  updatesBy?: 'cli' | 'unimux';
  defaultModel?: string;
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
  blocked?: BlockEntry;
  enabled: boolean;
  signedIn: boolean | null;
  agentReady: boolean;
  installMethods: InstallOption[];
  /** Cells and Agent mode sessions of this provider that run now. */
  runningSessions: number;
}

export type ProviderSignInStart = { ok: true; sessionId: string; ptyId?: string; headless?: boolean } | { ok: false; error: string };

export interface ProviderSignInState {
  sessionId: string;
  provider: ProviderId;
  phase: 'running' | 'browserOpened' | 'done' | 'failed' | 'timeout';
  message?: string;
}

export interface ProvidersApi {
  list(): Promise<ProviderView[]>;
  latest(id?: ProviderId, force?: boolean): Promise<Record<ProviderId, LatestVersion>>;
  update(id: ProviderId): Promise<InstallStartResult>;
  updateAll(): Promise<{ queued: ProviderId[] }>;
  signIn(id: ProviderId, methodIndex: number): Promise<ProviderSignInStart>;
  cancelSignIn(sessionId: string): void;
  signOut(id: ProviderId): Promise<{ ok: boolean; error?: string }>;
  setSecret(id: ProviderId, name: string, value: string | null): Promise<{ ok: boolean; error?: 'reserved' | 'vault' }>;
  secretNames(id: ProviderId): Promise<string[]>;
  diagnostics(id: ProviderId): Promise<string>;
  blocklist(): Promise<BlockEntry[]>;
}

// ── ids and names ────────────────────────────────────────────────────────────

const descriptorOf = (id: ProviderId): ProviderUiDescriptor | undefined => PROVIDER_REGISTRY.find((d) => d.id === id);
const isCustomOrEndpointKey = (id: string): boolean => id.startsWith('custom-') || id.startsWith('endpoint-');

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
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const MAX_HIDDEN_MODELS = 200;
const MAX_ENV = 64;
const MAX_ENV_VALUE = 8192;
const MAX_BINARY_PATH = 1024;

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isModelName = (v: unknown): v is string => typeof v === 'string' && MODEL_NAME.test(v);

function normalizePrefs(id: string, raw: Record<string, unknown>): ProviderPrefs {
  const out: ProviderPrefs = {};
  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
  if (raw.updatesBy === 'cli' || raw.updatesBy === 'unimux') out.updatesBy = raw.updatesBy;
  if (isModelName(raw.defaultModel)) out.defaultModel = raw.defaultModel;
  if (Array.isArray(raw.hiddenModels)) {
    const hidden = [...new Set(raw.hiddenModels.filter(isModelName))].slice(0, MAX_HIDDEN_MODELS);
    if (hidden.length) out.hiddenModels = hidden;
  }
  if (typeof raw.binaryPath === 'string') {
    const path = raw.binaryPath.trim();
    if (path.length >= 1 && path.length <= MAX_BINARY_PATH) out.binaryPath = path;
  }
  if (Array.isArray(raw.env)) {
    // The last value of a repeated name wins; the name keeps its first place.
    const env = new Map<string, string>();
    for (const item of raw.env) {
      if (!isPlainObject(item) || typeof item.name !== 'string' || typeof item.value !== 'string') continue;
      if (!ENV_NAME.test(item.name) || item.value.length > MAX_ENV_VALUE || isReservedEnvName(item.name, id)) continue;
      env.set(item.name, item.value);
    }
    const list = [...env].slice(0, MAX_ENV).map(([name, value]) => ({ name, value }));
    if (list.length) out.env = list;
  }
  return out;
}

/**
 * `settings.providers`: undefined unless a plain object. Keys must look like provider ids; `custom-*` and `endpoint-*` keys
 * survive only while their custom provider or endpoint exists (`customs`); other unknown keys stay (a newer build's provider).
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

/** The custom providers and endpoints of raw settings that carry a string id (the `customs` of normalizeProviderPrefsMap). */
export function providerCustomsOf(settings: unknown): { id: string }[] {
  const list = (key: string): unknown[] => {
    const value = isPlainObject(settings) ? settings[key] : undefined;
    return Array.isArray(value) ? value : [];
  };
  return [...list('customProviders'), ...list('endpoints')].filter((c): c is { id: string } => isPlainObject(c) && typeof c.id === 'string');
}
