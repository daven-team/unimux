// Gallery: the mark of every built-in provider and the generic fallback (custom, endpoint and unknown ids), at 16 and 20 px,
// on the sidebar surface and on the card surface.
import type { CSSProperties } from 'react';
import { ProviderIcon } from '../../../components/ProviderIcons';
import { PROVIDER_TOKEN_IDS } from '../../../theme/tokens';
import type { GallerySection } from '../types';

const SIZES = [16, 20] as const;
const SURFACES = [
  { id: 'sidebar', background: 'var(--surface-sidebar)' },
  { id: 'card', background: 'var(--surface-card)' },
] as const;
const IDS: readonly string[] = [...PROVIDER_TOKEN_IDS, 'custom-example', 'endpoint-example'];

const surfaces: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(var(--dialog-w-sm), 1fr))', gap: 'var(--space-6)' };
const panel: CSSProperties = { margin: 0, padding: 'var(--space-6)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', listStyle: 'none', display: 'grid', gap: 'var(--space-3)' };
const heading: CSSProperties = { margin: '0 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };
const item: CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-4)' };
const name: CSSProperties = { color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' };

function ProvidersGallery() {
  return (
    <div style={surfaces}>
      {SURFACES.map((surface) => (
        <div key={surface.id}>
          <h3 style={heading}>{`On --surface-${surface.id}`}</h3>
          <ul style={{ ...panel, background: surface.background }} data-gallery-surface={surface.id}>
            {IDS.map((id) => (
              <li key={id} style={item} data-gallery-provider={id}>
                {SIZES.map((size) => <ProviderIcon key={size} provider={id} size={size} />)}
                <span style={name}>{id}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export const section: GallerySection = { id: 'providers', title: 'Provider marks', render: () => <ProvidersGallery /> };
