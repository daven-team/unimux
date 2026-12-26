import type { ModelChoice } from '../../../shared/chat';
import { isCustomOrEndpointKey, type ProviderId } from '../../../shared/providers';
import { updateProviderPrefs } from '../../../shared/state';
import type { AppState } from '../../../shared/types';
import { ModelPicker } from '../models/ModelPicker';
import { useStore } from '../store';

/** Keeps what new chats and cells of a provider start with. An endpoint has one model, a part of its own settings. */
export const saveModelChoice = (s: AppState, id: ProviderId, { model, effort }: ModelChoice): AppState =>
  s.settings.endpoints?.some((endpoint) => endpoint.id === id) ? s : updateProviderPrefs(s, id, { defaultModel: model ?? undefined, defaultEffort: effort ?? undefined });

/** The model and the effort a provider starts with; with `offers` also which provider. */
export function ProviderModel({ id, offers, testId, onChange }: { id: ProviderId; offers?: (id: ProviderId) => boolean; testId: string; onChange: (choice: ModelChoice, id: ProviderId) => void }) {
  const prefs = useStore((st) => st.s.settings.providers?.[id]);
  const fixed = useStore((st) => (isCustomOrEndpointKey(id) ? st.s.settings.endpoints?.find((endpoint) => endpoint.id === id)?.model : undefined));
  return (
    <span className="provider-model">
      <ModelPicker form="field" provider={id} choice={{ model: fixed ?? prefs?.defaultModel ?? null, effort: prefs?.defaultEffort ?? null }} offers={offers} testId={testId} onChange={onChange} />
    </span>
  );
}
