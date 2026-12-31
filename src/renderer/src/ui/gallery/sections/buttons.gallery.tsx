// Gallery: Button and IconButton in every variant, size and state, and a tooltip bubble shown in place.
import type { CSSProperties, ReactNode } from 'react';
import { Button, type ButtonVariant } from '../../Button';
import { IconButton } from '../../IconButton';
import { Tooltip } from '../../Tooltip';
import type { IconButtonSize, Size } from '../../types';
import type { GallerySection } from '../types';

const SIZES: Size[] = ['sm', 'md', 'lg'];
const VARIANTS: ButtonVariant[] = ['primary', 'secondary', 'ghost', 'danger', 'link'];
const ICON_VARIANTS = ['ghost', 'secondary', 'danger', 'primary'] as const;
/** The state samples: a class that pins the look, or the disabled / loading props. */
const STATES = [
  { id: 'default', label: 'default' },
  { id: 'hover', label: 'hover', className: 'is-hover' },
  { id: 'focus', label: 'focus-visible', className: 'is-focus' },
  { id: 'active', label: 'active', className: 'is-active' },
  { id: 'disabled', label: 'disabled', disabled: true },
  { id: 'loading', label: 'loading', loading: true },
] as const;

const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-4)' };
const grid: CSSProperties = { display: 'grid', gridTemplateColumns: `max-content repeat(${STATES.length}, max-content)`, alignItems: 'center', gap: 'var(--space-4) var(--space-6)' };
const caption: CSSProperties = { color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };
const heading: CSSProperties = { margin: 'var(--space-6) 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };

function Caption({ children }: { children: ReactNode }) {
  return <span style={caption}>{children}</span>;
}

function ButtonGrid({ size }: { size: Size }) {
  return (
    <div style={grid}>
      <span />
      {STATES.map((s) => <Caption key={s.id}>{s.label}</Caption>)}
      {VARIANTS.map((variant) => [
        <Caption key={`${variant}-name`}>{variant}</Caption>,
        ...STATES.map((s) => (
          <span key={`${variant}-${s.id}`}>
            <Button
              variant={variant}
              size={size}
              icon={variant === 'link' ? undefined : 'plus'}
              className={'className' in s ? s.className : undefined}
              disabled={'disabled' in s ? s.disabled : undefined}
              loading={'loading' in s ? s.loading : undefined}
            >
              {variant === 'danger' ? 'Delete' : 'Save'}
            </Button>
          </span>
        )),
      ])}
    </div>
  );
}

function IconButtonGrid({ size }: { size: IconButtonSize }) {
  const states = [
    ...STATES.filter((s) => s.id !== 'loading'),
    { id: 'pressed', label: 'pressed', pressed: true } as const,
    { id: 'pressed-hover', label: 'pressed + hover', className: 'is-hover', pressed: true } as const,
  ];
  return (
    <div style={{ ...grid, gridTemplateColumns: `max-content repeat(${states.length}, max-content)` }}>
      <span />
      {states.map((s) => <Caption key={s.id}>{s.label}</Caption>)}
      {ICON_VARIANTS.map((variant) => [
        <Caption key={`${variant}-name`}>{variant}</Caption>,
        ...states.map((s) => (
          <span key={`${variant}-${s.id}`}>
            <IconButton
              icon={variant === 'danger' ? 'trash' : variant === 'primary' ? 'plus' : 'settings'}
              label={`${variant} ${s.label}`}
              variant={variant}
              size={size}
              className={'className' in s ? s.className : undefined}
              disabled={'disabled' in s ? s.disabled : undefined}
              pressed={'pressed' in s ? s.pressed : undefined}
            />
          </span>
        )),
      ])}
    </div>
  );
}

function ButtonsGallery() {
  return (
    <div>
      {SIZES.map((size) => (
        <div key={size}>
          <h3 style={heading}>Button, size {size}</h3>
          <ButtonGrid size={size} />
        </div>
      ))}
      <h3 style={heading}>Button with icons on both sides</h3>
      <div style={row}>
        <Button variant="primary" icon="send" iconRight="chevron-down">Send</Button>
        <Button iconRight="external">Open</Button>
        <Button variant="ghost" icon="refresh">Refresh</Button>
      </div>
      <h3 style={heading}>Button, size xs (the bar at the bottom)</h3>
      <div style={row}><Button variant="ghost" size="xs">v1.3.0</Button><Button variant="ghost" size="xs" icon="changelog">What is new</Button><Button variant="ghost" size="xs" loading>v1.3.0</Button></div>
      <h3 style={heading}>Inline, with words that wrap, and round</h3>
      <div style={{ display: 'grid', gap: 'var(--space-3)', width: 320, justifyItems: 'start' }}>
        <span>The words of the line below begin where these do.</span>
        <Button variant="ghost" size="sm" inline iconRight="chevron-right">Took 2 min 14 s</Button>
        <div style={{ width: 260 }}><Button field iconRight="chevron-down">A choice in a form</Button></div>
        <Button variant="secondary" wraps>Immer erlauben, dass dieses Werkzeug in diesem Projekt Dateien liest</Button>
        <div style={row}>
          <Button variant="primary" round icon="arrow-up" aria-label="Send" />
          <Button round icon="stop" aria-label="Stop" />
          <Button variant="primary" round icon="arrow-up" aria-label="Send" disabled />
        </div>
      </div>
      <h3 style={heading}>IconButton with a drawing, and as the tab that is shown</h3>
      <div style={row}>
        <IconButton icon={<span style={{ width: 16, height: 16, borderRadius: '50%', background: 'var(--chart-2)' }} />} label="A drawing" />
        <span role="tablist" aria-label="Tabs"><IconButton icon="settings" label="The shown tab" role="tab" aria-selected /></span>
      </div>
      {(['xs', ...SIZES] as const).map((size) => (
        <div key={size}>
          <h3 style={heading}>IconButton, size {size}</h3>
          <IconButtonGrid size={size} />
        </div>
      ))}
      <h3 style={heading}>Tooltip</h3>
      <div style={row}>
        <Tooltip content="A plain tooltip comes from the title">
          <Button>Hover for a plain tooltip</Button>
        </Tooltip>
        <Tooltip content={<span><b>Rich</b> tooltip content</span>}>
          <Button>Hover for a rich tooltip</Button>
        </Tooltip>
        <div className="ui-tooltip is-static" aria-hidden="true">The bubble as it shows</div>
      </div>
    </div>
  );
}

export const section: GallerySection = { id: 'buttons', title: 'Buttons and tooltips', render: () => <ButtonsGallery /> };
