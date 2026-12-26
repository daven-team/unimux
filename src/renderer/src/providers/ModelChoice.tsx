import type { ModelChoice } from '../../../shared/chat';
import { isCustomOrEndpointKey, type ProviderId } from '../../../shared/providers';
import { updateProviderPrefs } from '../../../shared/state';
import { ModelPicker } from '../models/ModelPicker';
import { update, useStore } from '../store';

/** The model and the effort that new chats of a provider start with. An endpoint has one model, a part of its own settings ("Edytuj"). */
export function ProviderModel({ id, owner, testId }: { id: ProviderId; owner?: string; testId: string }) {
  const prefs = useStore((st) => st.s.settings.providers?.[id]);
  const fixed = useStore((st) => (isCustomOrEndpointKey(id) ? st.s.settings.endpoints?.find((endpoint) => endpoint.id === id)?.model : undefined));
  if (fixed !== undefined) return <span className="provider-model">{fixed}</span>;
  const save = ({ model, effort }: ModelChoice) => update((s) => updateProviderPrefs(s, id, { defaultModel: model ?? undefined, defaultEffort: effort ?? undefined }));
  return (
    <span className="provider-model">
      <ModelPicker form="field" provider={id} choice={{ model: prefs?.defaultModel ?? null, effort: prefs?.defaultEffort ?? null }} canReset owner={owner} testId={testId} onChange={save} />
    </span>
  );
}
