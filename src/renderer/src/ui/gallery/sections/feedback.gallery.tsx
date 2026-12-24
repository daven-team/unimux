// Gallery: feedback. Toasts in every tone, with a repeat count and with an action (drawn in place; the buttons at the top
// send real ones to the window's ToastHost, a burst included), callouts in every tone with a title, actions and the close
// button, empty states, skeletons, the spinners and key caps.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Button } from '../../Button';
import { Callout, type CalloutTone } from '../../Callout';
import { EmptyState } from '../../EmptyState';
import { Kbd } from '../../Kbd';
import { Skeleton } from '../../Skeleton';
import { BusyRing, RefreshIcon, Spinner } from '../../Spinner';
import { toast, ToastView } from '../../Toast';
import type { Tone } from '../../types';
import type { GallerySection } from '../types';

const TOAST_TONES: Tone[] = ['neutral', 'accent', 'ok', 'warning', 'danger'];
const CALLOUT_TONES: CalloutTone[] = ['info', 'ok', 'warning', 'danger'];

const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-6)' };
const column: CSSProperties = { display: 'grid', gap: 'var(--space-4)', justifyItems: 'start' };
const callouts: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(var(--dialog-w-sm), 1fr))', gap: 'var(--space-5)' };
const panels: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(var(--dialog-w-sm), 1fr))', alignItems: 'start', gap: 'var(--space-6)' };
const panel: CSSProperties = { border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', background: 'var(--surface-card)' };
const sample: CSSProperties = { display: 'grid', gap: 'var(--space-2)', justifyItems: 'start' };
const caption: CSSProperties = { color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };
const heading: CSSProperties = { margin: 'var(--space-6) 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };

function Sample({ label, children }: { label: string; children: ReactNode }) {
  return <div style={sample}><span style={caption}>{label}</span>{children}</div>;
}

const noop = () => {};

/** Buttons that send real toasts: one per tone, one with an action, and a burst of ten repeats plus three others. */
function LiveToasts() {
  const [undone, setUndone] = useState(0);
  const burst = () => {
    for (let i = 0; i < 10; i++) toast({ tone: 'danger', text: 'The same error' });
    for (const text of ['First note', 'Second note', 'Third note']) toast({ tone: 'neutral', text });
  };
  return (
    <div style={row}>
      {TOAST_TONES.map((tone) => <Button key={tone} onClick={() => toast({ tone, text: `A ${tone} toast` })}>Toast {tone}</Button>)}
      <Button onClick={() => toast({ tone: 'neutral', text: 'Note removed', action: { label: 'Undo', onClick: () => setUndone((n) => n + 1) } })}>Toast with action</Button>
      <Button onClick={() => toast({ tone: 'warning', text: 'A sticky toast stays until it is closed, also after its action.', sticky: true, action: { label: 'Open folder', onClick: () => setUndone((n) => n + 1) } })}>Sticky toast</Button>
      <Button onClick={burst}>Burst</Button>
      {undone > 0 ? <span style={caption}>Undone {undone} times</span> : null}
    </div>
  );
}

function FeedbackGallery() {
  const [spinning, setSpinning] = useState(true);
  const [dismissed, setDismissed] = useState(false);
  return (
    <div>
      <h3 style={heading}>Live toasts</h3>
      <LiveToasts />

      <h3 style={heading}>Toasts</h3>
      <div style={column}>
        {TOAST_TONES.map((tone) => <Sample key={tone} label={tone}><ToastView row={{ tone, text: `Saved the ${tone} layout of the grid`, count: 1 }} /></Sample>)}
        <Sample label="repeated three times"><ToastView row={{ tone: 'danger', text: 'Could not reach the server', count: 3 }} /></Sample>
        <Sample label="with an action"><ToastView row={{ tone: 'neutral', text: 'Note removed', count: 1, action: { label: 'Undo', onClick: noop } }} /></Sample>
        <Sample label="long text"><ToastView row={{ tone: 'warning', text: 'The session ended while the cell was starting; the terminal is kept so its output can still be read and copied.', count: 1 }} /></Sample>
      </div>

      <h3 style={heading}>Callouts</h3>
      <div style={callouts}>
        {CALLOUT_TONES.map((tone) => <Callout key={tone} tone={tone}>A {tone} note in the flow of a page.</Callout>)}
        <Callout tone="warning" title="Subscription ends soon" actions={<><Button size="sm" variant="primary">Renew</Button><Button size="sm" variant="ghost">Later</Button></>}>
          The plan of this account ends in 3 days.
        </Callout>
        {dismissed
          ? <Button size="sm" onClick={() => setDismissed(false)}>Show the dismissable callout</Button>
          : <Callout tone="danger" title="Sign-in failed" onDismiss={() => setDismissed(true)}>The token was refused; sign in again.</Callout>}
      </div>

      <h3 style={heading}>Empty states</h3>
      <div style={panels}>
        <div style={panel}><EmptyState icon="library" title="No notes yet" description="Notes you write show up here." actions={<Button size="sm" icon="plus">New note</Button>} /></div>
        <div style={panel}><EmptyState icon="search" title="Nothing found" description="Try a shorter search." /></div>
        <div style={panel}><EmptyState title="Title only" /></div>
      </div>

      <h3 style={heading}>Skeletons</h3>
      <div style={panels}>
        <Sample label="three lines"><Skeleton lines={3} width={280} /></Sample>
        <Sample label="block 200 x 64, large radius"><Skeleton width={200} height={64} radius="lg" /></Sample>
        <Sample label="one line"><Skeleton lines={1} width={160} /></Sample>
      </div>

      <h3 style={heading}>Spinners</h3>
      <div style={row}>
        <Sample label="RefreshIcon"><span style={row}><RefreshIcon spinning={spinning} /><Button size="sm" onClick={() => setSpinning((v) => !v)}>{spinning ? 'Stop' : 'Spin'}</Button></span></Sample>
        <Sample label="Spinner 12 / 14 / 16 / 20"><span style={row}><Spinner size={12} /><Spinner /><Spinner size={16} /><Spinner size={20} label="Loading" /></span></Sample>
        <Sample label="BusyRing in a loading button"><Button loading>Saving</Button></Sample>
        <Sample label="BusyRing (sized by its class)"><BusyRing className="ui-spinner" /></Sample>
      </div>

      <h3 style={heading}>Key caps</h3>
      <div style={row}>
        <Sample label="Mod+Shift+A"><Kbd combo="Mod+Shift+A" /></Sample>
        <Sample label="Ctrl+K"><Kbd combo="Ctrl+K" /></Sample>
        <Sample label="Ctrl++"><Kbd combo="Ctrl++" /></Sample>
        <Sample label="F5"><Kbd combo="F5" /></Sample>
      </div>
    </div>
  );
}

export const section: GallerySection = { id: 'feedback', title: 'Feedback', render: () => <FeedbackGallery /> };
