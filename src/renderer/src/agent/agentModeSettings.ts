// The change of one field of `settings.agentMode`, and the ranges of its numbers. No UI here.
import { agentModeSettingsOf, normalizeAgentModeSettings, type AgentModeSettings } from '../../../shared/chat';
import type { Settings } from '../../../shared/types';

/** What the number fields offer: the ranges `normalizeAgentModeSettings` keeps. */
export const AGENT_MODE_RANGES = {
  maxLiveSessions: { min: 1, max: 16 },
  idleStopMinutes: { min: 1, max: 120 },
  approvalTimeoutMinutes: { min: 1, max: 240 },
  archiveAfterDays: { min: 0, max: 365 },
} as const satisfies Partial<Record<keyof AgentModeSettings, { min: number; max: number }>>;

/** `settings` with one field of `settings.agentMode` changed; the normalizer clamps the value and keeps the other fields. */
export function setAgentModeField<K extends keyof AgentModeSettings>(settings: Settings, key: K, value: AgentModeSettings[K]): Settings {
  const chosen = key === 'defaultPermission' ? { permissionChosen: true } : {};
  return { ...settings, agentMode: normalizeAgentModeSettings({ ...agentModeSettingsOf(settings), [key]: value, ...chosen }) };
}
