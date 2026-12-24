/** What the head of a chat offers and when the one-time note about Claude is due. */
import type { ModelInfo, PermissionLevel } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import type { ThreadModel } from './threadModel';

/** Without the models the provider hides and those the user hid (`ProviderPrefs.hiddenModels`). */
export function visibleModels(models: readonly ModelInfo[], hidden: readonly string[] | undefined): ModelInfo[] {
  return models.filter((m) => !m.hidden && !hidden?.includes(m.id));
}

/** The name some providers list for "no choice"; the picker has its own entry for that. */
const NO_CHOICE = 'default';

/** The models to pick from besides "Domyślny"; the `chosen` one is always among them. */
export function modelChoices(models: readonly ModelInfo[], hidden: readonly string[] | undefined, chosen: string | null): ModelInfo[] {
  const offered = visibleModels(models, hidden).filter((m) => m.id !== NO_CHOICE);
  if (chosen === null || offered.some((m) => m.id === chosen)) return offered;
  return [...offered, models.find((m) => m.id === chosen) ?? { id: chosen, label: chosen }];
}

export const PERMISSION_LABELS: Record<PermissionLevel, MessageKey> = {
  ask: 'Pytaj', auto: 'Automatycznie w projekcie', full: 'Pełny dostęp',
};

export function permissionChoices(): { value: PermissionLevel; label: MessageKey }[] {
  return (['ask', 'auto', 'full'] as const).map((value) => ({ value, label: PERMISSION_LABELS[value] }));
}

/** Whether the agents of a provider get the unimux tools, with which they can create an agent or a skill. */
export const hasUnimuxTools = (provider: string): boolean => PROVIDER_REGISTRY.every((p) => p.id !== provider || p.mcpInjection !== 'none');

/** The turn that started last; `null` before the first one. */
export function lastTurn({ order, entries }: ThreadModel): string | null {
  for (let i = order.length - 1; i >= 0; i--) {
    const entry = entries.get(order[i]);
    if (entry?.kind === 'user') return entry.turnId;
  }
  return null;
}

/** Whether anything was said in the thread; its notices do not count. */
export function hasMessages({ order, entries }: ThreadModel): boolean {
  return order.some((id) => {
    const kind = entries.get(id)?.kind;
    return kind === 'user' || kind === 'item';
  });
}

const API_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

/** Whether Claude runs on an API key instead of a subscription; `secretNames` are the names in the vault. */
export function claudeUsesApiKey(secretNames: readonly string[], env: readonly { name: string; value: string }[] | undefined): boolean {
  return API_KEYS.some((key) => secretNames.includes(key) || env?.some(({ name, value }) => name === key && value.trim() !== ''));
}

export function shouldShowClaudeNotice(s: { seen: boolean | undefined; provider: ProviderId; sessionReady: boolean; usesApiKey: boolean }): boolean {
  return !s.seen && s.provider === 'claude' && s.sessionReady && !s.usesApiKey;
}
