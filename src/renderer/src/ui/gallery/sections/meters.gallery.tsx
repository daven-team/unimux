// Gallery: Meter and Ring. Meters in every tone, the auto tone across its thresholds, both sizes and pace ticks; rings in
// every tone at 26 and 34 px with the provider icon inside, unknown (null) windows, a ring without the inner window, the
// clamped extremes and pace ticks. Neither primitive is interactive, so there are no hover or focus states to pin. The ring of
// what is used stands in a button, as an icon does.
import type { CSSProperties, ReactNode } from 'react';
import { ProviderIcon } from '../../../components/ProviderIcons';
import { IconButton } from '../../IconButton';
import { Meter } from '../../Meter';
import { Ring, UsedRing } from '../../Ring';
import type { Tone } from '../../types';
import type { GallerySection } from '../types';

const TONES: Tone[] = ['neutral', 'accent', 'ok', 'warning', 'danger', 'provider'];
const SIZES = [26, 34] as const;

const heading: CSSProperties = { margin: 'var(--space-6) 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };
const caption: CSSProperties = { color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };
const meters: CSSProperties = { display: 'grid', gridTemplateColumns: 'max-content minmax(0, var(--dialog-w-sm))', alignItems: 'center', gap: 'var(--space-4) var(--space-6)' };
const rings: CSSProperties = { display: 'grid', gridTemplateColumns: 'max-content repeat(6, max-content)', alignItems: 'center', gap: 'var(--space-4) var(--space-6)' };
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
    <div style={rings}>
      <span />
      {TONES.map((tone) => <Caption key={tone}>{tone}</Caption>)}
      {SIZES.flatMap((size) => [
        <Caption key={`${size}-name`}>{size} px</Caption>,
        ...TONES.map((tone) => (
          <Ring key={`${size}-${tone}`} size={size} outer={tone === 'danger' ? 6 : tone === 'warning' ? 22 : 64} inner={48} tone={tone} provider="claude" label={`${tone} ${size} px`}>
            <ProviderIcon provider="claude" size={size > 30 ? 14 : 12} />
          </Ring>
        )),
      ])}
    </div>
  );
}

function RingStates() {
  return (
    <div style={row}>
      {SIZES.map((size) => (
        <span key={size} style={row}>
          <LabelledRing text={`${size}: both unknown`}><Ring size={size} outer={null} inner={null} tone="neutral" provider="codex" label="both unknown" /></LabelledRing>
          <LabelledRing text={`${size}: weekly unknown`}><Ring size={size} outer={58} inner={null} tone="neutral" provider="codex" label="weekly unknown" /></LabelledRing>
          <LabelledRing text={`${size}: no weekly window`}><Ring size={size} outer={58} tone="neutral" provider="gemini" label="no weekly window" /></LabelledRing>
          <LabelledRing text={`${size}: 0 and 100`}><Ring size={size} outer={0} inner={100} tone="danger" provider="claude" label="0 and 100" /></LabelledRing>
          <LabelledRing text={`${size}: pace 25`}><Ring size={size} outer={70} inner={40} pace={25} tone="neutral" provider="claude" label="pace 25" /></LabelledRing>
          <LabelledRing text={`${size}: pace 80, warning`}><Ring size={size} outer={18} inner={30} pace={80} tone="warning" provider="codex" label="pace 80" /></LabelledRing>
          <LabelledRing text={`${size}: custom provider`}><Ring size={size} outer={45} inner={75} tone="provider" provider="endpoint-local" label="custom provider"><ProviderIcon provider="endpoint-local" size={12} /></Ring></LabelledRing>
        </span>
      ))}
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
