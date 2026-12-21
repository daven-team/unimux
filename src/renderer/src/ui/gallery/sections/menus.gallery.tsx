// Gallery: menus (plain, with icons, check marks, shortcuts, danger and disabled rows, headers, swatches, colour rows and a
// submenu row, rows in their hover and focus states), the context menu opened for real, and the hover card. The samples
// are drawn in place (the `inline` path: no Esc layer, no focus taken); the buttons at the top open the real ones.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Button } from '../../Button';
import { ContextMenuHost, openMenu, openMenuAt } from '../../ContextMenu';
import { HoverCard } from '../../HoverCard';
import { Menu } from '../../Menu';
import type { MenuItem } from '../../types';
import type { GallerySection } from '../types';

const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 'var(--space-6)' };
const sample: CSSProperties = { display: 'grid', gap: 'var(--space-2)', justifyItems: 'start' };
const caption: CSSProperties = { color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };
const heading: CSSProperties = { margin: 'var(--space-6) 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };
const text: CSSProperties = { margin: 0, color: 'var(--text-secondary)' };
const area: CSSProperties = {
  display: 'grid', placeItems: 'center', width: 'var(--dialog-w-sm)', height: 'var(--control-h-lg)',
  border: '1px dashed var(--border-subtle)', borderRadius: 'var(--radius-sm)', color: 'var(--text-secondary)',
};

function Sample({ label, children }: { label: string; children: ReactNode }) {
  return <div style={sample}><span style={caption}>{label}</span>{children}</div>;
}

const noop = () => {};

const PLAIN: MenuItem[] = [
  { id: 'copy', label: 'Copy', shortcut: 'Ctrl+C' },
  { id: 'paste', label: 'Paste', shortcut: 'Ctrl+V' },
  { id: 'select', label: 'Select all', shortcut: 'Ctrl+A' },
  { separator: true },
  { id: 'clear', label: 'Clear the terminal' },
];

const RICH: MenuItem[] = [
  { id: 'rename', label: 'Rename', icon: 'edit' },
  { id: 'wrap', label: 'Wrap lines', checked: true },
  { id: 'minimap', label: 'Show the minimap', checked: false },
  { id: 'move', label: 'Move to', icon: 'arrow-right', submenu: [{ id: 'left', label: 'Left' }, { id: 'right', label: 'Right' }] },
  { id: 'locked', label: 'Detach (not available)', icon: 'panel-right', disabled: true },
  { separator: true },
  { id: 'remove', label: 'Remove', icon: 'close', danger: true, shortcut: 'Del' },
];

const GROUPED: MenuItem[] = [
  { header: 'Profiles' },
  { id: 'work', label: 'Work', swatch: 'var(--provider-claude)' },
  { id: 'home', label: 'Home', swatch: 'var(--provider-codex)' },
  { separator: true },
  { header: 'Colour' },
  { colors: ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)'], onPick: noop },
];

const STATES: MenuItem[] = [
  { id: 'rest', label: 'At rest' },
  { id: 'hover', label: 'Hover' },
  { id: 'focus', label: 'Keyboard focus' },
  { id: 'danger', label: 'Danger hover', danger: true },
];

function LiveMenus() {
  const [last, setLast] = useState('');
  const items = (): MenuItem[] => [
    { id: 'open', label: 'Open', shortcut: 'Enter', onSelect: () => setLast('Open') },
    { id: 'split', label: 'Open beside', onSelect: () => setLast('Open beside') },
    { id: 'more', label: 'More', submenu: [{ id: 'copy-path', label: 'Copy the path', onSelect: () => setLast('Copy the path') }, { id: 'reveal', label: 'Show in the folder', onSelect: () => setLast('Show in the folder') }] },
    { separator: true },
    { id: 'delete', label: 'Delete', danger: true, onSelect: () => setLast('Delete') },
  ];
  return (
    <div style={row}>
      <Button iconRight="chevron-down" onClick={(e) => openMenuAt(e.currentTarget, items())}>Open a menu</Button>
      <div style={area} onContextMenu={(e) => { e.preventDefault(); openMenu(e.clientX, e.clientY, items()); }}>Right-click here</div>
      <HoverCard
        trigger={<Button>Hover or focus me</Button>}
        content={() => <p style={text}>A hover card: it opens after 250 ms, stays while the pointer is over it and closes 80 ms after leaving.</p>}
      />
      {last ? <span style={caption}>Last choice: {last}</span> : null}
      <ContextMenuHost />
    </div>
  );
}

function MenusGallery() {
  return (
    <div>
      <h3 style={heading}>Live</h3>
      <LiveMenus />

      <h3 style={heading}>Menus</h3>
      <div style={row}>
        <Sample label="plain with shortcuts"><Menu inline items={PLAIN} onClose={noop} ariaLabel="Plain menu" /></Sample>
        <Sample label="icons, checks, submenu, disabled, danger"><Menu inline items={RICH} onClose={noop} ariaLabel="Rich menu" /></Sample>
        <Sample label="headers, swatches, colour row"><Menu inline items={GROUPED} onClose={noop} ariaLabel="Grouped menu" /></Sample>
        <Sample label="row states">
          <Menu inline items={STATES} onClose={noop} ariaLabel="Row states" demoStates={{ hover: 'hover', focus: 'focus', danger: 'hover' }} />
        </Sample>
      </div>
    </div>
  );
}

export const section: GallerySection = { id: 'menus', title: 'Menus', render: () => <MenusGallery /> };
