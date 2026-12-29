// Gallery: page. PageFrame with its content and in each of its states, the drawings of PageArt, and an empty page with long
// German texts at 320 px.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { ExampleList } from '../../ExampleList';
import { Icon } from '../../Icon';
import { IconButton } from '../../IconButton';
import { Item } from '../../Item';
import { PageArt } from '../../PageArt';
import { PageFrame, type PageState } from '../../PageFrame';
import { PageHead } from '../../PageHead';
import { PanelList } from '../../Panel';
import { SegmentedControl } from '../../SegmentedControl';
import type { MenuItem } from '../../types';
import type { GallerySection } from '../types';

const grid: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 'var(--space-6)' };
const box: CSSProperties = { display: 'flex', flexDirection: 'column', boxSizing: 'border-box', width: 640, height: 420, border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)', background: 'var(--surface-page)', overflow: 'auto' };
const sample: CSSProperties = { display: 'grid', gap: 'var(--space-2)' };
const noop = () => {};
const more: MenuItem[] = [{ id: 'pause', label: 'Pause refreshing', icon: 'pause' }];

function Sample({ label, width, height, children }: { label: string; width?: number; height?: number; children: ReactNode }) {
  return <div style={sample}><span className="ui-gallery-value">{label}</span><div style={{ ...box, ...(width ? { width } : null), ...(height ? { height } : null) }}>{children}</div></div>;
}

function Usage() {
  const [days, setDays] = useState('7');
  const [tab, setTab] = useState('model');
  return (
    <PageFrame
      title="Usage" more={more} primary={{ label: 'Add', icon: 'plus', onClick: noop }}
      controls={<SegmentedControl ariaLabel="Period" value={days} onChange={setDays} options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }]} />}
      tabs={{ value: tab, onChange: setTab, ariaLabel: 'Pages', tabs: [{ id: 'model', label: 'This week' }, { id: 'project', label: 'Releases' }] }}
    >
      <PanelList ariaLabel="Models"><Item title="Sonnet" meta="$8.10" /><Item title="Codex" meta="$4.75" /></PanelList>
    </PageFrame>
  );
}

const states: { label: string; readOnly?: string; state: PageState }[] = [
  { label: 'empty', state: { kind: 'empty', title: 'Teach agents your ways', text: 'A skill is an instruction an agent takes when it needs it.', art: <PageArt name="skills" />, action: { label: 'New skill', onClick: noop } } },
  { label: 'loading', state: { kind: 'loading' } },
  { label: 'error', state: { kind: 'error', onRetry: noop, raw: 'EACCES: permission denied, open usage.jsonl' } },
  { label: 'no project', state: { kind: 'noProject', title: 'Open the folder agents should work in', art: <PageArt name="dashboard" />, action: { label: 'Open folder', icon: 'folder', onClick: noop } } },
  { label: 'signed out', state: { kind: 'signedOut', title: 'Here you will see how much agents use', art: <PageArt name="usage" />, action: { label: 'Connect Claude or Codex', onClick: noop } } },
  { label: 'read only', readOnly: 'A newer version of unimux wrote this. You can look, not change.', state: { kind: 'empty', title: 'Teach agents your ways', art: <PageArt name="skills" />, action: { label: 'New skill', onClick: noop } } },
];

export const section: GallerySection = {
  id: 'page',
  title: 'Page: frame, states, drawings',
  render: () => (
    <>
      <h3 className="ui-gallery-group-title">PageArt</h3>
      <div style={grid}><PageArt name="dashboard" /><PageArt name="skills" /><PageArt name="usage" /></div>
      <h3 className="ui-gallery-group-title">PageHead</h3>
      <div style={grid}>
        <Sample label="a page over the work, with its X" height={80}><PageHead title="New agent" close={{ onClose: noop }} /></Sample>
        <Sample label="a page inside another one: the way back and a mark" height={80}><PageHead as="h2" title="Providers" before={<><IconButton icon="arrow-left" label="Back" /><Icon name="plug" size={20} /></>} /></Sample>
      </div>
      <h3 className="ui-gallery-group-title">PageFrame</h3>
      <div style={grid}>
        <Sample label="content, controls and tabs"><Usage /></Sample>
        {states.map(({ label, state, readOnly }) => (
          <Sample key={label} label={label}><PageFrame title="Page" more={label === 'loading' ? undefined : more} readOnly={readOnly} state={state} primary={{ label: 'New thing', onClick: noop }} /></Sample>
        ))}
        <Sample label="empty with examples" height={520}>
          <PageFrame title="Dashboard" state={{ kind: 'empty', title: 'What do you want to keep an eye on?', content: <ExampleList ariaLabel="Examples" examples={['Draw my commits of the last 14 days', 'Write down what is left to do here']} onSend={noop} onFill={noop} hints={{ send: 'Sends at once', fill: 'Puts it into the field' }} /> }} />
        </Sample>
        <Sample label="320 px, German" width={320} height={520}>
          <PageFrame title="Automatisierungen" more={more} state={{ kind: 'signedOut', title: 'Hier siehst du, wie viel deine Agenten verbrauchen', text: 'Gezählt werden die Unterhaltungen auf diesem Computer.', art: <PageArt name="usage" />, action: { label: 'Claude oder Codex verbinden', onClick: noop } }} />
        </Sample>
        <Sample label="nothing for this filter"><PageFrame title="Usage" controls={<SegmentedControl ariaLabel="Days" value="30" onChange={noop} options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }]} />} state={{ kind: 'empty', title: 'Nothing in these 30 days' }} /></Sample>
        <Sample label="read only, no project"><PageFrame title="Page" readOnly="A newer version of unimux wrote this. You can look, not change." state={{ kind: 'noProject', title: 'Open the folder agents should work in', action: { label: 'Open folder', icon: 'folder', onClick: noop } }} /></Sample>
        <Sample label="320 px, German, a button without an icon" width={320} height={200}><PageFrame title="Automatisierungen" more={more} primary={{ label: 'Automatisierung hinzufügen', onClick: noop }}>{null}</PageFrame></Sample>
        <Sample label="320 px, German, head" width={320} height={520}>
          <PageFrame title="Nutzungsübersicht" more={more} primary={{ label: 'Karte hinzufügen', icon: 'plus', onClick: noop }} controls={<SegmentedControl ariaLabel="Zeitraum" value="7" onChange={noop} options={[{ value: '7', label: '7 Tage' }, { value: '30', label: '30 Tage' }, { value: '90', label: '90 Tage' }]} />}>
            <Item title="Rechnungsverarbeitung" media={<Icon name="folder" size={16} />} />
          </PageFrame>
        </Sample>
      </div>
    </>
  ),
};
