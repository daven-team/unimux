/** What the head of a chat offers, and whether the sentence about Claude is due before a first message. */
import type { ModelInfo, PermissionLevel } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import { PROVIDER_REGISTRY, type AgentTransport } from '../../../shared/providers.gen';
import type { ThreadModel } from './threadModel';

/** "default" is how some programs call no choice at all; the picker has no such row. */
export const realModels = (models: readonly ModelInfo[]): ModelInfo[] => models.filter((m) => m.id !== 'default');

/** The models to pick from in a form without the picker; the `chosen` one is always among them. */
export function modelChoices(models: readonly ModelInfo[], chosen: string | null): ModelInfo[] {
  const offered = realModels(models).filter((m) => !m.hidden || m.id === chosen);
  return chosen === null || offered.some((m) => m.id === chosen) ? offered : [...offered, { id: chosen, label: chosen }];
}

export const PERMISSION_LABELS: Record<PermissionLevel, MessageKey> = {
  ask: 'Pytaj', auto: 'Automatycznie w projekcie', full: 'Pełny dostęp',
};

export function permissionChoices(): { value: PermissionLevel; label: MessageKey }[] {
  return (['ask', 'auto', 'full'] as const).map((value) => ({ value, label: PERMISSION_LABELS[value] }));
}

/**
 * What an agent of a provider with this `transport` may do at a level, in one line (its name goes in as `provider`): the modes of
 * `claude/session.rs`, `policy_for` of `codex/map.rs`, `permission_for` of `policy.rs` (Pi asks nobody) and `mode_for` of `acp/flavor.rs`.
 */
export function permissionNote(transport: AgentTransport | null, level: PermissionLevel): MessageKey {
  switch (transport) {
    case 'claude-stream-json':
      if (level === 'ask') return 'Pyta przed zmianą plików i przed większością poleceń.';
      if (level === 'auto') return 'Zmienia pliki projektu bez pytania, pyta przed większością poleceń.';
      break;
    case 'codex-app-server':
      if (level === 'ask') return 'Pracuje w folderze projektu bez pytania, pyta, zanim zmieni coś poza nim.';
      if (level === 'auto') return 'Nigdy nie pyta. Twoich plików poza folderem projektu nie może zmienić.';
      break;
    case 'pi-rpc':
      if (level !== 'full') return '{provider} nie pyta o zgodę: ten czat działa z pełnym dostępem.';
      break;
    default:
      if (level === 'ask') return '{provider} pyta o zgodę według własnych zasad.';
      if (level === 'auto') return '{provider} pyta rzadziej, jeśli ma taki tryb. Jeśli nie, pyta jak zwykle.';
      return '{provider} pracuje bez pytania, także poza projektem, jeśli ma taki tryb. Jeśli nie, dalej pyta.';
  }
  return 'Zmienia pliki i uruchamia polecenia bez pytania, także poza projektem.';
}

/** Whether a provider never asks before it acts (Pi): its chats always have full access (`permission_for` of `policy.rs`). */
export const asksNobody = (transport: AgentTransport | null): boolean => transport === 'pi-rpc';

/** The level a chat really gets on a provider with this `transport`. */
export const levelOn = (transport: AgentTransport | null, level: PermissionLevel): PermissionLevel => (asksNobody(transport) ? 'full' : level);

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

const API_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

/** Whether Claude runs on an API key or a cloud account instead of a subscription; `secretNames` are the names in the vault. */
export function claudeUsesApiKey(secretNames: readonly string[], env: readonly { name: string; value: string }[] | undefined): boolean {
  return API_KEYS.some((key) => secretNames.includes(key) || env?.some(({ name, value }) => name === key && !['', '0', 'false'].includes(value.trim())));
}

/** One sentence for the user's own account, once, before the first message to Claude goes out. A key has terms of its own. */
export const isNoticeDue = (s: { seen: boolean | undefined; provider: ProviderId; usesApiKey: boolean }): boolean => !s.seen && s.provider === 'claude' && !s.usesApiKey;
