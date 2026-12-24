// Settings, section "Tryb Agent" (1.3.0, plan 06 AG-6.10): its rows for the registry and the change of one field of
// `settings.agentMode`. No UI here: the registry loads this file with the page, the section itself is lazy.
import { agentModeSettingsOf, normalizeAgentModeSettings, type AgentModeSettings } from '../../../shared/chat';
import type { Settings } from '../../../shared/types';
import type { SettingsRowDef } from '../settings/registry';

export const AGENT_MODE_ROWS: readonly SettingsRowDef[] = [
  { id: 'defaultPermission', titleKey: 'Domyślne uprawnienia nowych wątków', keywords: ['uprawnienia'] },
  { id: 'maxLiveSessions', titleKey: 'Najwięcej aktywnych sesji', keywords: ['sesje'] },
  { id: 'idleStopMinutes', titleKey: 'Zatrzymuj bezczynne sesje po (min)', keywords: ['sesje'] },
  { id: 'approvalTimeoutMinutes', titleKey: 'Czas na odpowiedź na prośbę o zgodę (min)', keywords: ['uprawnienia'] },
  { id: 'archiveAfterDays', titleKey: 'Archiwizuj nieużywane wątki po (dniach, 0 = nigdy)', keywords: ['archiwum'] },
  { id: 'turnSteps', titleKey: 'Kroki zakończonej tury', descriptionKey: 'Gdy agent skończy, jego kroki są jednym wierszem, który otwiera kliknięcie. Odpowiedź oraz obrazy i pliki, które Ci przekazał, zostają na widoku. Zmiany w plikach zobaczysz po otwarciu wiersza.' },
  { id: 'mediaSpace', titleKey: 'Obrazy i pliki czatów', descriptionKey: 'unimux trzyma kopie obrazów i plików z czatów. Gdy jest ich za dużo, najstarsze obrazy z pracy i odpowiedzi agentów znikają same. To, co dodajesz lub co agent Ci przekazał, zostaje.' },
  { id: 'claudeNotice', titleKey: 'Pokaż ponownie informację o Claude', keywords: ['Claude'] },
  { id: 'capsPerProject', titleKey: 'Najwięcej agentów w projekcie', keywords: ['Agenci uruchamiani przez agentów'] },
  { id: 'capsMaxDepth', titleKey: 'Najgłębsze zagnieżdżenie', keywords: ['Agenci uruchamiani przez agentów'] },
  { id: 'capsPerMinute', titleKey: 'Uruchomień na minutę', keywords: ['Agenci uruchamiani przez agentów'] },
  { id: 'capsPerDay', titleKey: 'Uruchomień na dzień', keywords: ['Agenci uruchamiani przez agentów'] },
];

/** What the number fields offer: the ranges `normalizeAgentModeSettings` keeps. */
export const AGENT_MODE_RANGES = {
  maxLiveSessions: { min: 1, max: 16 },
  idleStopMinutes: { min: 1, max: 120 },
  approvalTimeoutMinutes: { min: 1, max: 240 },
  archiveAfterDays: { min: 0, max: 365 },
} as const satisfies Partial<Record<keyof AgentModeSettings, { min: number; max: number }>>;

/** `settings` with one field of `settings.agentMode` changed; the normalizer clamps the value and keeps the other fields. */
export function setAgentModeField<K extends keyof AgentModeSettings>(settings: Settings, key: K, value: AgentModeSettings[K]): Settings {
  return { ...settings, agentMode: normalizeAgentModeSettings({ ...agentModeSettingsOf(settings), [key]: value }) };
}
