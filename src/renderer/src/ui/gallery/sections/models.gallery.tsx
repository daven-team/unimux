// Gallery: the choice of a model and its effort, in the head of a chat and as a field.
import { useState, type CSSProperties } from 'react';
import type { ModelChoice } from '../../../../../shared/chat';
import type { ProviderId } from '../../../../../shared/providers';
import { ModelPicker } from '../../../models/ModelPicker';
import type { GallerySection } from '../types';

const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-6)', marginBottom: 'var(--space-5)' };

function Choice({ form, first }: { form: 'pill' | 'field'; first: ProviderId }) {
  const [{ provider, choice }, setChosen] = useState<{ provider: ProviderId; choice: ModelChoice }>({ provider: first, choice: { model: null, effort: null } });
  return <ModelPicker form={form} provider={provider} choice={choice} offers={() => true} onChange={(next, on) => setChosen({ provider: on, choice: next })} />;
}

function ModelsGallery() {
  return (
    <div>
      <h3 className="ui-gallery-group-title">In the head of a chat</h3>
      <div style={row}>
        <Choice form="pill" first="claude" />
        <Choice form="pill" first="codex" />
        <ModelPicker form="pill" provider="claude" choice={{ model: 'opus[1m]', effort: 'high' }} reported="claude-opus-5-6" disabled onChange={() => undefined} />
      </div>
      <h3 className="ui-gallery-group-title">In a form</h3>
      <div style={{ ...row, maxWidth: 480 }}><Choice form="field" first="claude" /></div>
    </div>
  );
}

export const section: GallerySection = { id: 'models', title: 'Models', render: () => <ModelsGallery /> };
