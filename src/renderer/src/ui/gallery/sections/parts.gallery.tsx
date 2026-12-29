// Gallery: parts. What ended the hand-made copies: the three heads side by side, the box for code, the names of groups, the list
// under a field, radios, sliders and swatches, with their states.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { PICKER_COLORS } from '../../../../../shared/state';
import { Card } from '../../Card';
import { CodeBox } from '../../CodeBox';
import { Icon } from '../../Icon';
import { IconButton } from '../../IconButton';
import { Input } from '../../Input';
import { Item } from '../../Item';
import { MoreButton } from '../../MoreButton';
import { PanelHeader, PanelList } from '../../Panel';
import { Radio } from '../../Radio';
import { SectionLabel } from '../../SectionLabel';
import { Slider } from '../../Slider';
import '../../ScrollEdges.css';
import { Suggest, type SuggestItem } from '../../Suggest';
import { Swatches } from '../../Swatches';
import type { MenuItem } from '../../types';
import { WorkHead } from '../../WorkHead';
import type { GallerySection } from '../types';

const NARROW = 280;
const side: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 'var(--space-8)' };
const column: CSSProperties = { display: 'grid', gap: 'var(--space-5)', justifyItems: 'stretch' };
const frame: CSSProperties = { display: 'flex', overflow: 'hidden', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)' };
const more: MenuItem[] = [{ id: 'refresh', label: 'Refresh', icon: 'refresh' }];
const noop = () => {};

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <><h3 className="ui-gallery-group-title">{title}</h3><div style={side}>{children}</div></>;
}

/** A panel, the work and another panel, as they stand in the window. */
function Heads() {
  return (
    <div style={{ ...frame, width: 960, height: 180 }}>
      <div style={{ flex: 'none', width: 240, background: 'var(--surface-sidebar)' }}>
        <PanelHeader title="Agents" actions={<><IconButton icon="compose" label="New chat" size="sm" /><MoreButton items={more} label="More for agents" size="sm" /></>} />
        <PanelList ariaLabel="Agents"><Item title="Clover" media={<Icon name="agent" size={16} />} selected onClick={noop} /><Item title="Reviewer" media={<Icon name="agent" size={16} />} onClick={noop} /></PanelList>
      </div>
      <div style={{ flex: 1, minWidth: 0, borderInline: '1px solid var(--border-subtle)' }}>
        <WorkHead mark="database" path={['atlas (local)', 'products']} state="Read only" action={{ label: 'Run', icon: 'play', primary: true, onClick: noop }} more={more} />
      </div>
      <div style={{ flex: 'none', width: 240, background: 'var(--surface-sidebar)' }}>
        <PanelHeader lead={<IconButton icon="chevron-left" label="Back" size="sm" />} title="user:1" extra={<span style={{ flex: 1, color: 'var(--text-muted)', fontSize: 'var(--text-xs)' }}>hash</span>} actions={<IconButton icon="more-horizontal" label="More for the key" size="sm" />} />
        <PanelHeader title="Library" subtitle="24 notes and prompts" actions={<IconButton icon="plus" label="Add a note" size="sm" />} />
        <PanelList ariaLabel="Library"><SectionLabel count={1}>Pinned</SectionLabel><Item title="Release checklist" media={<Icon name="note" size={16} />} onClick={noop} /></PanelList>
      </div>
    </div>
  );
}

const BRANCHES: SuggestItem[] = [
  { id: 'main', label: 'main', icon: <Icon name="branch" size={14} />, note: 'today', group: 'Local' },
  { id: 'dark', label: 'feature/dark-and-light', icon: <Icon name="branch" size={14} />, note: '2 days ago', group: 'Local' },
  { id: 'release', label: 'release/1.3.0-with-a-name-that-is-much-too-long-for-the-list', icon: <Icon name="branch" size={14} />, note: '3 weeks ago', group: 'Remote' },
  { id: 'gone', label: 'gone', icon: <Icon name="branch" size={14} />, note: 'not on the server', group: 'Remote', disabled: true },
];

function Suggestions() {
  const [text, setText] = useState('ma');
  const [active, setActive] = useState(1);
  const [chosen, setChosen] = useState('main');
  return (
    <div style={{ ...column, gap: 'var(--space-2)', width: 340 }}>
      <Input aria-label="Branch" value={text} onChange={setText} role="combobox" aria-expanded aria-controls="gallery-suggest" aria-activedescendant={`gallery-suggest-${active}`}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          setActive((at) => Math.max(0, Math.min(BRANCHES.length - 2, at + (e.key === 'ArrowDown' ? 1 : -1))));
        }} />
      <Suggest id="gallery-suggest" ariaLabel="Branches" items={BRANCHES} active={active} chosen={chosen} onActive={setActive} onPick={(i) => { setChosen(BRANCHES[i].id); setText(String(BRANCHES[i].label)); }} />
    </div>
  );
}

function Choices() {
  const [way, setWay] = useState('auto');
  const [volume, setVolume] = useState(70);
  const [color, setColor] = useState<string>(PICKER_COLORS[4]);
  return (
    <>
      <div role="radiogroup" aria-label="How to install" style={{ ...column, width: 320 }}>
        <Radio name="gallery-way" label="Automatically" description="unimux runs the installer and shows what it says." checked={way === 'auto'} onChange={() => setWay('auto')} />
        <Radio name="gallery-way" label="By hand" description="You get the command to copy." checked={way === 'hand'} onChange={() => setWay('hand')} />
        <Radio name="gallery-way" label="With npm (there is no Node.js here)" disabled checked={false} onChange={noop} />
      </div>
      <div style={column}>
        <span className="ui-gallery-value">radio: normal, hover, focus-visible, chosen, chosen + focus</span>
        <span className="ui-gallery-row" role="radiogroup" aria-label="Pinned radios">
          {[['normal', ''], ['hover', 'is-hover'], ['focus', 'is-focus'], ['chosen', ''], ['chosen-focus', 'is-focus']].map(([id, state]) => (
            <Radio key={id} name={`gallery-pinned-${id}`} aria-label={id} className={state} checked={id.startsWith('chosen')} onChange={noop} />
          ))}
        </span>
        <Slider aria-label="Volume" min={0} max={100} value={volume} shown={`${volume}%`} onChange={setVolume} />
        <Slider aria-label="Volume turned off" min={0} max={100} value={30} shown="30%" disabled onChange={noop} />
        <div style={{ width: 200 }}><Swatches ariaLabel="Colour" colors={PICKER_COLORS} value={color} onPick={setColor} /></div>
      </div>
    </>
  );
}

export const section: GallerySection = {
  id: 'parts',
  title: 'Heads, code, group names, suggestions, choices',
  render: () => (
    <>
      <Group title="PanelHeader beside WorkHead"><Heads /></Group>
      <Group title="CodeBox on a card, and on the page itself">
        <div style={{ width: 420 }}><Card title="The command"><CodeBox label="The command" onCopy={noop}>{'npm install --global @anthropic-ai/claude-code\n# then sign in'}</CodeBox></Card></div>
        <div style={{ ...column, width: 420 }}><CodeBox onPage>ssh -L 5432:localhost:5432 alice@10.0.0.4</CodeBox><CodeBox onPage label="A long answer">{'Error: connect ECONNREFUSED 127.0.0.1:5432\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)'}</CodeBox></div>
      </Group>
      <Group title="SectionLabel">
        <div style={{ width: NARROW }}><SectionLabel>Hosts</SectionLabel><SectionLabel count={12}>With a count</SectionLabel><SectionLabel as="h4">Ein sehr langer Gruppenname, der nicht in das Panel passt</SectionLabel></div>
      </Group>
      <Group title="Suggest: the list under a field"><Suggestions /></Group>
      <Group title="CodeBox that fills a card, and Suggest without a frame, which takes the keys itself">
        <div style={{ width: 420 }}><Card padding="none" title="npm test"><CodeBox flush label="Output">{'42 passed\n0 failed'}</CodeBox></Card></div>
        <div style={{ width: 320, padding: 'var(--space-3) 0', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)' }}><Suggest plain id="gallery-plain" ariaLabel="Branches in place" items={BRANCHES} active={0} chosen={BRANCHES[1].id} onActive={noop} onPick={noop} onKeyDown={noop} /></div>
        <div style={{ width: 320, padding: 'var(--space-3) 0', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)' }}><Suggest plain wraps id="gallery-wraps" ariaLabel="Branches with whole names" items={BRANCHES} active={2} chosen={BRANCHES[2].id} onActive={noop} onPick={noop} /></div>
      </Group>
      <Group title="Scroll edges: a line where there is more">
        <div className="ui-scroll-edges" role="group" aria-label="A long text" tabIndex={0} style={{ width: 320, height: 72, overflowY: 'auto' }}>{Array.from({ length: 8 }, (_, i) => <div key={i}>Line {i + 1}</div>)}</div>
      </Group>
      <Group title="Scroll edges, top only: the part ends at the edge of its window">
        <div style={{ width: 320, height: 96, overflow: 'hidden', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: 'var(--space-3) var(--space-5)' }}>A head that stays</div>
          <div ref={(el) => { if (el) el.scrollTop = 20; }} className="ui-scroll-edges ui-scroll-edges--top" role="group" aria-label="A long text to the edge" tabIndex={0} style={{ flex: 1, minHeight: 0, padding: '0 var(--space-5)', overflowY: 'auto' }}>{Array.from({ length: 8 }, (_, i) => <div key={i}>Line {i + 1}</div>)}</div>
        </div>
      </Group>
      <Group title="Radio, Slider, Swatches"><Choices /></Group>
    </>
  ),
};
