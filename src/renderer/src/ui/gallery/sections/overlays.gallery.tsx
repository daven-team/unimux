// Gallery: the overlays (Dialog in every size, ConfirmDialog default, danger and busy, Popover at every placement). The
// samples are drawn in place (the `inline` path: no portal, scrim, focus trap or Esc layer); the buttons at the top open
// the real ones over the page.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Badge } from '../../Badge';
import { Button } from '../../Button';
import { ConfirmDialog, useConfirm } from '../../ConfirmDialog';
import { Dialog, type DialogSize } from '../../Dialog';
import { Input } from '../../Input';
import { Field } from '../../Field';
import { Item } from '../../Item';
import { PanelList } from '../../Panel';
import { Popover, type Placement } from '../../Popover';
import { Select } from '../../Select';
import '../../ScrollEdges.css';
import type { GallerySection } from '../types';

const SIZES: DialogSize[] = ['sm', 'md', 'lg', 'xl'];
const PLACEMENTS: Placement[] = ['bottom-start', 'bottom-end', 'top-start', 'top-end', 'right-start', 'left-start'];

const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 'var(--space-6)' };
const column: CSSProperties = { display: 'grid', gap: 'var(--space-6)', justifyItems: 'start' };
const sample: CSSProperties = { display: 'grid', gap: 'var(--space-2)', justifyItems: 'start' };
const caption: CSSProperties = { color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };
const heading: CSSProperties = { margin: 'var(--space-6) 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };
const text: CSSProperties = { margin: 0, color: 'var(--text-secondary)' };

function Sample({ label, children }: { label: string; children: ReactNode }) {
  return <div style={sample}><span style={caption}>{label}</span>{children}</div>;
}

const noop = () => {};

/**
 * Buttons that open the real overlays: a dialog with a field, a select and a popover of its own (both render inside the
 * dialog panel, above it), a confirm through useConfirm, and a popover.
 */
function LiveOverlays() {
  const [dialog, setDialog] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState('local');
  const [inner, setInner] = useState<HTMLElement | null>(null);
  const [popover, setPopover] = useState<HTMLElement | null>(null);
  const [answer, setAnswer] = useState('');
  const [side, setSide] = useState(false);
  const confirm = useConfirm();
  const closeDialog = () => { setDialog(false); setInner(null); };
  const ask = async () => {
    const yes = await confirm({ title: 'Remove the project?', message: 'Its grids and notes are removed too.', confirmLabel: 'Remove', tone: 'danger' });
    setAnswer(yes ? 'confirmed' : 'cancelled');
  };
  return (
    <div style={row}>
      <Button onClick={() => setDialog(true)}>Open dialog</Button>
      <Button testId="gallery-open-side" onClick={() => setSide(true)}>Open dialog with a side</Button>
      <SideDialog open={side} onClose={() => setSide(false)} name="live" />
      <Button onClick={() => void ask()}>Ask to confirm</Button>
      <Button onClick={(e) => { const el = e.currentTarget; setPopover((open) => (open ? null : el)); }} aria-expanded={popover !== null}>Toggle popover</Button>
      {answer ? <span style={caption}>Last confirm: {answer}</span> : null}
      <Dialog
        open={dialog}
        onClose={closeDialog}
        title="Project"
        footer={<><Button onClick={closeDialog}>Cancel</Button><Button variant="primary" onClick={closeDialog}>Save</Button></>}
      >
        <div style={column}>
          <Field label="Name"><Input value={name} onChange={setName} autoFocus /></Field>
          <Field label="Kind">
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="local">Local</option>
              <option value="ssh">SSH</option>
              <option value="wsl">WSL</option>
            </Select>
          </Field>
          <Button onClick={(e) => { const el = e.currentTarget; setInner((open) => (open ? null : el)); }} aria-expanded={inner !== null}>Toggle popover in the dialog</Button>
        </div>
        <Popover open={inner !== null} anchor={inner} onClose={() => setInner(null)} ariaLabel="Popover in the dialog">
          <p style={text}>Above the dialog panel. A press on the scrim closes only this popover.</p>
        </Popover>
      </Dialog>
      <Popover open={popover !== null} anchor={popover} onClose={() => setPopover(null)} ariaLabel="Popover sample">
        <p style={text}>A popover next to its button.</p>
      </Popover>
    </div>
  );
}

const VERSIONS = [
  { id: '1.3.0', date: '30 Dec 2026', badge: <Badge tone="accent">New</Badge> },
  { id: '1.2.8', date: '8 Dec 2026', badge: <Badge tone="ok">Installed</Badge> },
  ...['1.2.7', '1.2.6', '1.2.5', '1.2.4', '1.2.3', '1.2.1', '1.2.0'].map((id) => ({ id, date: '10 Nov 2026', badge: null })),
];

/** A dialog with a side: a list on the ground, what is chosen on the sheet. The arrows choose at once. */
function SideDialog({ inline = false, open = true, onClose = noop, name }: { inline?: boolean; open?: boolean; onClose?: () => void; name: string }) {
  const [version, setVersion] = useState('1.3.0');
  return (
    <Dialog
      inline={inline}
      open={open}
      onClose={onClose}
      size="xl"
      title="What is new"
      testId={`gallery-side-${name}`}
      side={(
        <PanelList role="listbox" ariaLabel={`Versions (${name})`}>
          {VERSIONS.map((v) => <Item key={v.id} title={v.id} description={v.date} meta={v.badge} selected={v.id === version} onFocus={() => setVersion(v.id)} onClick={() => setVersion(v.id)} />)}
        </PanelList>
      )}
    >
      <div style={{ padding: 'var(--space-7) calc(var(--space-8) + var(--control-h-lg)) var(--space-4) var(--space-8)' }}>
        <h3 style={{ margin: 0, fontSize: 'var(--text-2xl)', fontWeight: 'var(--weight-semibold)' }}>Talking with agents</h3>
        <p style={text}>unimux {version}</p>
      </div>
      <div className="ui-scroll-edges ui-scroll-edges--top" role="region" aria-label={`Notes (${name})`} tabIndex={0} style={{ flex: 1, minHeight: 0, padding: 'var(--space-4) var(--space-8) var(--space-8)', overflowY: 'auto' }}>
        {Array.from({ length: 9 }, (_, i) => <p key={i} style={{ ...text, maxWidth: 580, marginBottom: 'var(--space-5)' }}>Next to the grid of terminals there is a second mode now: talking with agents that have a name and a face. Projects, grids and settings stay as they are.</p>)}
      </div>
    </Dialog>
  );
}

function OverlaysGallery() {
  return (
    <div>
      <h3 style={heading}>Live</h3>
      <LiveOverlays />

      <h3 style={heading}>Dialog sizes</h3>
      <div style={column}>
        {SIZES.map((size) => (
          <Sample key={size} label={size}>
            <Dialog
              inline
              open
              onClose={noop}
              size={size}
              title={`Dialog ${size}`}
              footer={<><Button>Cancel</Button><Button variant="primary">Save</Button></>}
            >
              <p style={text}>Body text of a {size} dialog. Long content scrolls inside the body.</p>
            </Dialog>
          </Sample>
        ))}
        <Sample label="xl with a side"><div style={{ width: 'var(--dialog-w-xl)', height: 440 }}><SideDialog inline name="wide" /></div></Sample>
        <Sample label="the same under 680 px: the side is gone, the body has to offer the list"><div style={{ width: 600, height: 240 }}><SideDialog inline name="narrow" /></div></Sample>
        <Sample label="not dismissable">
          <Dialog inline open onClose={noop} size="sm" title="Installing" dismissable={false}>
            <p style={text}>No close button, Esc and the scrim do nothing.</p>
          </Dialog>
        </Sample>
      </div>

      <h3 style={heading}>ConfirmDialog</h3>
      <div style={row}>
        <Sample label="default">
          <ConfirmDialog inline open testId="gallery-confirm-default" title="Restart the agent?" message="The running turn stops." confirmLabel="Restart" onConfirm={noop} onCancel={noop} />
        </Sample>
        <Sample label="danger">
          <ConfirmDialog inline open testId="gallery-confirm-danger" tone="danger" title="Delete the note?" message="This cannot be undone." confirmLabel="Delete" onConfirm={noop} onCancel={noop} />
        </Sample>
        <Sample label="busy">
          <ConfirmDialog inline open testId="gallery-confirm-busy" tone="danger" busy title="Delete the note?" message="This cannot be undone." confirmLabel="Delete" onConfirm={noop} onCancel={noop} />
        </Sample>
      </div>

      <h3 style={heading}>Popover placements</h3>
      <div style={row}>
        {PLACEMENTS.map((placement) => (
          <Sample key={placement} label={placement}>
            <Popover inline open anchor={null} onClose={noop} placement={placement}>
              <p style={text}>Popover content</p>
            </Popover>
          </Sample>
        ))}
      </div>
    </div>
  );
}

export const section: GallerySection = { id: 'overlays', title: 'Overlays', render: () => <OverlaysGallery /> };
