// Gallery: the whole icon registry with names, at every size.
import type { CSSProperties } from 'react';
import { Icon, type IconSize } from '../../Icon';
import { ICONS, type IconName } from '../../icons/registry';
import type { GallerySection } from '../types';

const SIZES: IconSize[] = [12, 14, 16, 20];
const NAMES = (Object.keys(ICONS) as IconName[]).sort();

const list: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 'var(--space-4)', margin: 0, padding: 0, listStyle: 'none' };
const item: CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--text-primary)' };
const name: CSSProperties = { color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)' };

function IconsGallery() {
  return (
    <ul style={list}>
      {NAMES.map((n) => (
        <li key={n} style={item} data-gallery-icon={n}>
          {SIZES.map((size) => <Icon key={size} name={n} size={size} />)}
          <span style={name}>{n}</span>
        </li>
      ))}
    </ul>
  );
}

export const section: GallerySection = { id: 'icons', title: 'Icons', render: () => <IconsGallery /> };
