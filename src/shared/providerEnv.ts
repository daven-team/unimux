// The rules of a provider's environment editor (1.3.0, plan 04): its rows, the gateway presets and the name check. Pure; the
// values themselves live in `settings.providers[id].env` (plain rows) and in the encrypted vault (secret rows).
import { isEnvName, isReservedEnvName, type ProviderId } from './providers';
import type { MessageKey } from './i18n';

/** One variable of the editor; `isSet` = the vault holds a value for this secret (the value itself is never read back). */
export type EnvRow = { name: string; value: string; secret: boolean; isSet?: boolean };

export type EnvPresetId = 'anthropicGateway' | 'openaiGateway';

export interface EnvPreset { id: EnvPresetId; labelKey: MessageKey; rows: EnvRow[] }

export const ENV_PRESETS: readonly EnvPreset[] = [
  {
    id: 'anthropicGateway',
    labelKey: 'Bramka zgodna z Anthropic',
    rows: [
      { name: 'ANTHROPIC_BASE_URL', value: '', secret: false },
      { name: 'ANTHROPIC_AUTH_TOKEN', value: '', secret: true },
      // Empty on purpose: a key of the user's account is not used with the gateway.
      { name: 'ANTHROPIC_API_KEY', value: '', secret: false },
    ],
  },
  {
    id: 'openaiGateway',
    labelKey: 'Bramka zgodna z OpenAI',
    rows: [
      { name: 'OPENAI_BASE_URL', value: '', secret: false },
      { name: 'OPENAI_API_KEY', value: '', secret: true },
    ],
  },
];

/** The presets a provider can use: Claude and Codex speak one protocol each; an endpoint has its address in its own settings. */
export function envPresetsFor(id: ProviderId): readonly EnvPreset[] {
  if (id.startsWith('endpoint-')) return [];
  if (id === 'claude') return ENV_PRESETS.filter((p) => p.id === 'anthropicGateway');
  if (id === 'codex') return ENV_PRESETS.filter((p) => p.id === 'openaiGateway');
  return ENV_PRESETS;
}

/** Names compare without case, like Windows and the vault do. */
const sameName = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();

/** `rows` with the missing variables of the preset at the end, in its order; a row that exists is never changed. `except`: a variable that is not added. */
export function applyEnvPreset(rows: EnvRow[], presetId: EnvPresetId, except: string | null = null): EnvRow[] {
  const preset = ENV_PRESETS.find((p) => p.id === presetId);
  const missing = (preset?.rows ?? []).filter((row) => row.name !== except && !rows.some((r) => sameName(r.name, row.name)));
  return [...rows, ...missing.map((row) => ({ ...row }))];
}

/** Whether the key `keyName` goes to a gateway: the address that comes with it in a preset is among `rows` (a secret one has no value here). */
export function goesToGateway(keyName: string | null, rows: readonly { name: string; value?: string }[]): boolean {
  const preset = ENV_PRESETS.find((p) => p.rows.some((row) => row.name === keyName));
  return preset !== undefined && rows.some((row) => row.value !== '' && sameName(row.name, preset.rows[0].name));
}

/**
 * The plain variables after the key `keyName` went to the vault or out of it. The vault wins over them, so a saved key has none of
 * its name beside it; without one a gateway gets an empty one, like from its preset: else a key of the system would go there.
 * `secretNames`: what else the vault has, as the address of the gateway may be a secret too.
 */
export function envAroundKey<T extends { name: string; value: string }>(env: readonly T[], keyName: string, isSaved: boolean, secretNames: readonly string[] = []): { name: string; value: string }[] {
  const others = env.filter(({ name }) => !sameName(name, keyName));
  if (isSaved) return others;
  return others.length === env.length && goesToGateway(keyName, [...env, ...secretNames.map((name) => ({ name }))]) ? [...env, { name: keyName, value: '' }] : [...env];
}

/** Why `name` cannot be a variable of provider `id` (`taken` = the names of the other rows), or null. */
export function envNameError(name: string, id: ProviderId, taken: string[]): MessageKey | null {
  if (!isEnvName(name)) return 'Nieprawidłowa nazwa zmiennej';
  if (isReservedEnvName(name, id)) return 'Tej zmiennej nie można ustawić';
  if (taken.some((t) => sameName(t, name))) return 'Ta zmienna już jest na liście';
  return null;
}
