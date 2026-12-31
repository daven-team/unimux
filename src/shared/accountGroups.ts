/**
 * 1.3.1: groups of the user's own AI accounts. A group names accounts of one provider that take turns: which one works next is up to
 * its rule. Claude Code and Codex have one sign-in each on a computer, so a group never runs two accounts at once; it says between
 * which accounts the switcher (shared/autoSwitch.ts) may move. Rust (unimux-accounts groups.rs) runs the same rules. Pure.
 */
import type { UsageProvider } from './usage';

/** `order`: one account until its limit, then the first of the list with room (never written). `spread`: the work evenly over them. */
export type GroupRule = 'order' | 'spread';

export interface AccountGroup {
  id: string;
  provider: UsageProvider;
  name: string;
  /** Account keys (`accountKey` of shared/autoSwitch.ts) in their order. */
  accounts: string[];
  /** Absent: `order`. */
  rule?: 'spread';
  /** The account that works only while none of `accounts` has room; never one of them. */
  reserve?: string;
}

export const MAX_ACCOUNT_GROUPS = 20;
export const MAX_GROUP_ACCOUNTS = 30;
export const MAX_GROUP_NAME = 60;

const GROUP_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** An id a cell, a chat or an agent may name; the group itself may be gone (then it is like none). */
export const isGroupId = (value: unknown): value is string => typeof value === 'string' && GROUP_ID.test(value);

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const keyOf = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 && value.length <= 160 ? value.toLowerCase() : undefined);

export const ruleOf = (group: Pick<AccountGroup, 'rule'>): GroupRule => group.rule ?? 'order';

/** The saved groups that can be ones; undefined without any. */
export function normalizeAccountGroups(value: unknown): AccountGroup[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: AccountGroup[] = [];
  for (const raw of value) {
    if (out.length >= MAX_ACCOUNT_GROUPS) break;
    if (!isRecord(raw) || !isGroupId(raw.id) || out.some((group) => group.id === raw.id)) continue;
    if (raw.provider !== 'claude' && raw.provider !== 'codex') continue;
    if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.trim().length > MAX_GROUP_NAME) continue;
    const accounts: string[] = [];
    for (const item of Array.isArray(raw.accounts) ? raw.accounts : []) {
      const key = keyOf(item);
      if (key && !accounts.includes(key) && accounts.length < MAX_GROUP_ACCOUNTS) accounts.push(key);
    }
    const reserve = keyOf(raw.reserve);
    out.push({
      id: raw.id, provider: raw.provider, name: raw.name.trim(), accounts,
      ...(raw.rule === 'spread' ? { rule: 'spread' as const } : {}),
      ...(reserve && !accounts.includes(reserve) ? { reserve } : {}),
    });
  }
  return out.length ? out : undefined;
}

/** The saved default groups; one that is gone or of the other provider is none. */
export function normalizeDefaultGroups(value: unknown, groups: readonly AccountGroup[] | undefined): Partial<Record<UsageProvider, string>> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Partial<Record<UsageProvider, string>> = {};
  for (const provider of ['claude', 'codex'] as const) {
    const id = value[provider];
    if (typeof id === 'string' && groups?.some((group) => group.id === id && group.provider === provider)) out[provider] = id;
  }
  return Object.keys(out).length ? out : undefined;
}

export const groupsOf = (settings: { groups?: AccountGroup[] }, provider: UsageProvider): AccountGroup[] =>
  (settings.groups ?? []).filter((group) => group.provider === provider);

/** The group with this id, when it is one of `provider`. */
export const groupById = (settings: { groups?: AccountGroup[] }, provider: UsageProvider, id: string | undefined): AccountGroup | undefined =>
  (id ? groupsOf(settings, provider).find((group) => group.id === id) : undefined);

/** Every account of the group in the order they take over, the reserve last. */
export const groupKeys = (group: AccountGroup): string[] => (group.reserve ? [...group.accounts, group.reserve] : group.accounts);

/** The settings with `group` in place of the one with its id, or added. */
export function withGroup<S extends { groups?: AccountGroup[] }>(settings: S, group: AccountGroup): S {
  const all = settings.groups ?? [];
  return { ...settings, groups: all.some((g) => g.id === group.id) ? all.map((g) => (g.id === group.id ? group : g)) : [...all, group] };
}

/** The settings without the group `id`, also where it was the default one. */
export function withoutGroup<S extends { groups?: AccountGroup[]; group?: Partial<Record<UsageProvider, string>> }>(settings: S, id: string): S {
  const groups = (settings.groups ?? []).filter((g) => g.id !== id);
  const group = Object.fromEntries(Object.entries(settings.group ?? {}).filter(([, value]) => value !== id)) as Partial<Record<UsageProvider, string>>;
  return { ...settings, groups: groups.length ? groups : undefined, group: Object.keys(group).length ? group : undefined };
}
