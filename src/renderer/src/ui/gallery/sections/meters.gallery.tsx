// Gallery: Meter and Ring. Meters in every tone, the auto tone across its thresholds, both sizes and pace ticks; the ring in
// every tone and with the numbers where its drawing changes: full, nearly full, nearly empty, empty, not known. Neither is
// interactive, so there are no hover or focus states to pin. The ring of what is used stands in a button, as an icon does.
import type { CSSProperties, ReactNode } from 'react';
import { ProviderIcon } from '../../../components/ProviderIcons';
import { IconButton } from '../../IconButton';
import { Meter } from '../../Meter';
import { Ring, UsedRing } from '../../Ring';
import { autoTone } from '../../ringGeometry';
import type { Tone } from '../../types';
import type { GallerySection } from '../types';

const TONES: Tone[] = ['neutral', 'accent', 'ok', 'warning', 'danger', 'provider'];

const heading: CSSProperties = { margin: 'var(--space-6) 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };
const caption: CSSProperties = { color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };
const meters: CSSProperties = { display: 'grid', gridTemplateColumns: 'max-content minmax(0, var(--dialog-w-sm))', alignItems: 'center', gap: 'var(--space-4) var(--space-6)' };
const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-6)' };
const cell: CSSProperties = { display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-2)' };

function Caption({ children }: { children: ReactNode }) {
  return <span style={caption}>{children}</span>;
}

function LabelledRing({ text, children }: { text: string; children: ReactNode }) {
  return <span style={cell}>{children}<Caption>{text}</Caption></span>;
}

function MeterRows() {
  const rows: { name: string; node: ReactNode }[] = [
    ...TONES.map((tone) => ({ name: tone, node: <Meter value={62} tone={tone} provider={tone === 'provider' ? 'claude' : undefined} label={`${tone} 62 %`} /> })),
    { name: 'neutral, provider codex', node: <Meter value={40} provider="codex" tone="neutral" label="codex 40 %" /> },
    ...[20, 70, 71, 90, 91, 100].map((value) => ({ name: `auto, ${value} % used`, node: <Meter value={value} tone="auto" provider="gemini" label={`auto ${value} %`} /> })),
    { name: 'sm', node: <Meter value={55} size="sm" provider="claude" label="sm 55 %" /> },
    { name: 'md', node: <Meter value={55} size="md" provider="claude" label="md 55 %" /> },
    { name: 'pace ahead (used 70, pace 45)', node: <Meter value={70} tone="auto" pace={45} provider="claude" label="pace ahead" /> },
    { name: 'pace behind (used 20, pace 60)', node: <Meter value={20} tone="auto" pace={60} provider="codex" label="pace behind" /> },
    { name: 'sm with pace', node: <Meter value={35} size="sm" pace={50} provider="claude" label="sm pace" /> },
    { name: 'empty (0)', node: <Meter value={0} provider="claude" label="empty" /> },
    { name: 'full (140, clamped)', node: <Meter value={140} tone="auto" label="full" /> },
  ];
  return (
    <div style={meters}>
      {rows.flatMap(({ name, node }) => [<Caption key={`${name}-name`}>{name}</Caption>, <span key={`${name}-meter`}>{node}</span>])}
    </div>
  );
}

function RingTones() {
  return (
    <div style={row}>
      {TONES.map((tone) => <LabelledRing key={tone} text={tone}><Ring left={tone === 'danger' ? 6 : tone === 'warning' ? 22 : 64} tone={tone} label={tone}><ProviderIcon provider="claude" size={18} /></Ring></LabelledRing>)}
    </div>
  );
}

function RingStates() {
  return (
    <div style={row}>
      {[100, 98, 64, 27, 5, 1, 0, null].map((left) => (
        <LabelledRing key={left} text={left === null ? 'not known' : `${left} % left`}>
          <Ring left={left} tone={left === null || left >= 30 ? 'provider' : left < 10 ? 'danger' : 'warning'} label={left === null ? 'not known' : `${left} % left`}><ProviderIcon provider="codex" size={18} /></Ring>
        </LabelledRing>
      ))}
      {([[76, 5], [100, 100], [3, 22], [48, 0], [64, null]] as const).map(([left, inner]) => (
        <LabelledRing key={`${left} ${inner}`} text={`${left} and ${inner ?? 'not known'}`}>
          <Ring left={left} tone={autoTone(left) === 'neutral' ? 'provider' : autoTone(left)} inner={{ left: inner, tone: autoTone(inner) === 'neutral' ? 'provider' : autoTone(inner) }} label={`${left} % and ${inner ?? 'not known'}`}><ProviderIcon provider="claude" size={18} /></Ring>
        </LabelledRing>
      ))}
      <LabelledRing text="60, a count"><Ring size={60} left={64} tone="neutral" label="64 %" /></LabelledRing>
    </div>
  );
}

function UsedRings() {
  return (
    <div style={row}>
      {[0, 8, 50, 84, 100].map((used) => <LabelledRing key={used} text={`${used} % used`}><IconButton icon={<UsedRing used={used} />} label={`${used} % used`} /></LabelledRing>)}
      <LabelledRing text="nearly full"><IconButton icon={<UsedRing used={92} tone="warning" />} label="92 % used" /></LabelledRing>
      <LabelledRing text="full"><IconButton icon={<UsedRing used={100} tone="danger" />} label="100 % used" /></LabelledRing>
      <LabelledRing text="its card is open"><IconButton icon={<UsedRing used={8} />} label="8 % used, open" pressed /></LabelledRing>
    </div>
  );
}

function MetersGallery() {
  return (
    <div>
      <h3 style={heading}>Meters</h3>
      <MeterRows />
      <h3 style={heading}>Ring tones</h3>
      <RingTones />
      <h3 style={heading}>Ring states</h3>
      <RingStates />
      <h3 style={heading}>What is used, in a button</h3>
      <UsedRings />
    </div>
  );
}

export const section: GallerySection = { id: 'meters', title: 'Meters and rings', render: () => <MetersGallery /> };
