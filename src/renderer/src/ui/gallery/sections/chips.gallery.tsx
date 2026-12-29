// Gallery: Chip and Badge in every tone (with icons, dots and the remove button, whose hover and focus states are pinned),
// a chip for every built-in provider and the custom fallback, and cards with and without a header, actions, a kebab menu and
// body padding. The kebab menus open through the ContextMenuHost of the menus section.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { PROVIDER_TOKEN_IDS } from '../../../theme/tokens';
import { Badge } from '../../Badge';
import { Button } from '../../Button';
import { Card } from '../../Card';
import { Chip } from '../../Chip';
import { IconButton } from '../../IconButton';
import type { MenuItem, Tone } from '../../types';
import type { GallerySection } from '../types';

const TONES: Tone[] = ['neutral', 'accent', 'ok', 'warning', 'danger', 'provider'];

const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-4)' };
const grid: CSSProperties = { display: 'grid', gridTemplateColumns: 'max-content repeat(6, max-content)', alignItems: 'center', gap: 'var(--space-4) var(--space-6)' };
const cards: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(var(--dialog-w-sm), 1fr))', alignItems: 'start', gap: 'var(--space-6)' };
const caption: CSSProperties = { color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };
const heading: CSSProperties = { margin: 'var(--space-6) 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };
const text: CSSProperties = { margin: 0, color: 'var(--text-secondary)' };
const list: CSSProperties = { margin: 0, padding: 0, listStyle: 'none' };
const listRow: CSSProperties = { display: 'flex', justifyContent: 'space-between', padding: 'var(--space-4) var(--space-6)', borderTop: '1px solid var(--border-subtle)', color: 'var(--text-secondary)' };

function Caption({ children }: { children: ReactNode }) {
  return <span style={caption}>{children}</span>;
}

const noop = () => {};
const MENU: MenuItem[] = [
  { id: 'rename', label: 'Rename', icon: 'edit', onSelect: noop },
  { id: 'duplicate', label: 'Duplicate', icon: 'duplicate', onSelect: noop },
  { separator: true },
  { id: 'remove', label: 'Remove', icon: 'trash', danger: true, onSelect: noop },
];

function ToneGrid() {
  return (
    <div style={grid}>
      <span />
      <Caption>chip</Caption>
      <Caption>chip with icon</Caption>
      <Caption>removable</Caption>
      <Caption>badge</Caption>
      <Caption>badge with dot</Caption>
      <Caption>badge with icon</Caption>
      {TONES.map((tone) => {
        const provider = tone === 'provider' ? 'claude' : undefined;
        return [
          <Caption key={`${tone}-name`}>{tone}</Caption>,
          <span key={`${tone}-chip`}><Chip tone={tone} provider={provider}>{tone}</Chip></span>,
          <span key={`${tone}-icon`}><Chip tone={tone} provider={provider} icon="tag">with icon</Chip></span>,
          <span key={`${tone}-remove`}><Chip tone={tone} provider={provider} onRemove={noop}>removable</Chip></span>,
          <span key={`${tone}-badge`}><Badge tone={tone} provider={provider}>{tone}</Badge></span>,
          <span key={`${tone}-dot`}><Badge tone={tone} provider={provider} dot>{tone}</Badge></span>,
          <span key={`${tone}-badge-icon`}><Badge tone={tone} provider={provider} icon="branch">{tone}</Badge></span>,
        ];
      })}
    </div>
  );
}

/** Chips that remove themselves, so the remove button can be tried; "Reset" brings them back. */
function RemovableChips() {
  const all = ['main', 'feature', 'bugfix', 'a very long branch name that ends in an ellipsis when the chip runs out of room'];
  const [shown, setShown] = useState(all);
  return (
    <div style={row}>
      {shown.map((name) => (
        <span key={name} style={{ maxWidth: 'var(--dialog-w-sm)', display: 'inline-flex' }}>
          <Chip icon="branch" onRemove={() => setShown((s) => s.filter((n) => n !== name))}>{name}</Chip>
        </span>
      ))}
      <Button size="sm" variant="ghost" onClick={() => setShown(all)}>Reset</Button>
    </div>
  );
}

function ChipsGallery() {
  return (
    <div>
      <h3 style={heading}>A chip that is a button</h3>
      <div style={row}>
        <Chip tone="warning" onClick={noop}>Full access</Chip>
        <Chip tone="neutral" icon="tag" onClick={noop}>with icon</Chip>
        <Chip tone="warning" disabled onClick={noop}>disabled</Chip>
      </div>
      <h3 style={heading}>Tones</h3>
      <ToneGrid />

      <h3 style={heading}>Remove button states</h3>
      <div style={row}>
        <Caption>hover</Caption>
        <span className="ui-chip ui-chip--accent ui-chip--removable">
          <span className="ui-chip__label">hover</span>
          <IconButton className="ui-chip__remove is-hover" icon="close" label="Remove (hover)" size="sm" />
        </span>
        <Caption>focus-visible</Caption>
        <span className="ui-chip ui-chip--accent ui-chip--removable">
          <span className="ui-chip__label">focus</span>
          <IconButton className="ui-chip__remove is-focus" icon="close" label="Remove (focus)" size="sm" />
        </span>
        <Caption>active</Caption>
        <span className="ui-chip ui-chip--accent ui-chip--removable">
          <span className="ui-chip__label">active</span>
          <IconButton className="ui-chip__remove is-active" icon="close" label="Remove (active)" size="sm" />
        </span>
      </div>

      <h3 style={heading}>Live removable chips</h3>
      <RemovableChips />

      <h3 style={heading}>Providers</h3>
      <div style={row}>
        {PROVIDER_TOKEN_IDS.map((id) => <Chip key={id} provider={id}>{id}</Chip>)}
        <Chip provider="endpoint-local">custom endpoint</Chip>
      </div>
      <div style={{ ...row, marginTop: 'var(--space-4)' }}>
        {PROVIDER_TOKEN_IDS.map((id) => <Badge key={id} provider={id} dot>{id}</Badge>)}
      </div>

      <h3 style={heading}>Badge over an icon (solid)</h3>
      <div style={row}><Badge solid tone="accent">2</Badge><Badge solid tone="accent">99+</Badge></div>

      <h3 style={heading}>Cards</h3>
      <div style={cards}>
        <Card><p style={text}>A card without a header: only the padded body.</p></Card>
        <Card title="Title only"><p style={text}>A header with a title and the padded body under it.</p></Card>
        <Card title="With actions" actions={<><Badge tone="ok" dot>connected</Badge><IconButton icon="refresh" label="Refresh" size="sm" /></>}>
          <p style={text}>Actions sit at the right of the header.</p>
        </Card>
        <Card title="With a menu" menu={MENU}><p style={text}>The kebab button opens the card menu.</p></Card>
        <Card title="Actions and a menu" actions={<Button size="sm" variant="ghost" icon="plus">Add</Button>} menu={MENU}>
          <p style={text}>Both together: actions first, the kebab button last.</p>
        </Card>
        <Card title="A long title that does not fit in one line of the card header and ends in an ellipsis" menu={MENU}>
          <p style={text}>The title is cut, the menu stays.</p>
        </Card>
        <Card title="No padding" padding="none" menu={MENU}>
          <ul style={list}>
            {['claude', 'codex', 'gemini'].map((id) => <li key={id} style={listRow}><Chip provider={id}>{id}</Chip><span>row content</span></li>)}
          </ul>
        </Card>
      </div>
    </div>
  );
}

export const section: GallerySection = { id: 'chips', title: 'Chips, badges and cards', render: () => <ChipsGallery /> };
