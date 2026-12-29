// Gallery: lists. A whole panel (PanelHeader with a subtitle and actions, PanelToolbar with a search field, a listbox of
// Items with media, descriptions, meta badges and row actions) in normal and compact density, every row state pinned
// (hover, focus, pressed, selected), a list and a tree, an empty list, the densities, cards of rows, cards in a grid, and the two
// kinds of tabs.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Badge } from '../../Badge';
import { Button } from '../../Button';
import { Card } from '../../Card';
import { EmptyState } from '../../EmptyState';
import { Icon } from '../../Icon';
import { IconButton } from '../../IconButton';
import { Item, ItemButton, ItemGlyph } from '../../Item';
import { PanelHeader, PanelList, PanelToolbar } from '../../Panel';
import { RowCard } from '../../RowCard';
import { SearchField } from '../../SearchField';
import { SegmentedControl } from '../../SegmentedControl';
import { Switch } from '../../Switch';
import { WindowTabs } from '../../WindowTabs';
import type { GallerySection } from '../types';

const panels: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(var(--dialog-w-sm), 1fr))', alignItems: 'start', gap: 'var(--space-6)' };
const panel: CSSProperties = { display: 'flex', flexDirection: 'column', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', background: 'var(--surface-sidebar)', minWidth: 0 };
const column: CSSProperties = { display: 'grid', gap: 'var(--space-5)', justifyItems: 'stretch' };
const sample: CSSProperties = { display: 'grid', gap: 'var(--space-2)' };
const caption: CSSProperties = { color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };
const heading: CSSProperties = { margin: 'var(--space-6) 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };

const face: CSSProperties = { width: 'var(--list-face)', height: 'var(--list-face)', borderRadius: 'var(--radius-pill)', background: 'var(--surface-track)' };

const PROJECTS = [
  { id: 'atlas', name: 'Atlas', path: 'D:/work/atlas', cells: 4 },
  { id: 'harbor', name: 'Harbor', path: 'D:/work/harbor-service-with-a-long-folder-name', cells: 1 },
  { id: 'lumen', name: 'Lumen', path: '~/code/lumen', cells: 0 },
  { id: 'quill', name: 'Quill', path: '~/code/quill', cells: 2 },
];

function Sample({ label, children }: { label: string; children: ReactNode }) {
  return <div style={sample}><span style={caption}>{label}</span>{children}</div>;
}

const rowActions = (name: string, size: 'xs' | 'sm' = 'sm') => (
  <>
    <IconButton icon="edit" label={`Rename ${name}`} size={size} />
    <IconButton icon="close" label={`Close ${name}`} size={size} />
  </>
);

/** A working panel: type to filter, click or press Enter to select, arrows move between rows. */
function ProjectsPanel({ density, label }: { density: 'normal' | 'compact'; label: string }) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('atlas');
  const shown = PROJECTS.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div style={panel} data-density={density}>
      <PanelHeader title={label} subtitle={`${PROJECTS.length} projects`} actions={<><IconButton icon="folder-plus" label="Add a project" size="sm" /><IconButton icon="more-horizontal" label="More actions" size="sm" /></>} />
      <PanelToolbar><SearchField value={query} onChange={setQuery} onClear={() => setQuery('')} placeholder="Filter projects" aria-label={`Filter ${label}`} /></PanelToolbar>
      <PanelList ariaLabel={label} role="listbox">
        {shown.map((p) => (
          <Item
            key={p.id}
            media={<Icon name="folder" size={16} />}
            title={p.name}
            description={p.path}
            meta={p.cells > 0 ? <Badge tone="accent">{p.cells}</Badge> : null}
            actions={rowActions(p.name)}
            selected={p.id === selected}
            onClick={() => setSelected(p.id)}
          />
        ))}
      </PanelList>
      {shown.length === 0 ? <EmptyState icon="search" title="Nothing found" description="Try a shorter filter." /> : null}
    </div>
  );
}

const noop = () => {};

/** Every row state pinned through the .is-* twins, in a plain list. */
function RowStates() {
  const rows: { label: string; className?: string; selected?: boolean }[] = [
    { label: 'normal' },
    { label: 'hover (actions shown)', className: 'is-hover' },
    { label: 'focus-visible', className: 'is-focus' },
    { label: 'pressed', className: 'is-active' },
    { label: 'selected', selected: true },
    { label: 'selected + hover', className: 'is-hover', selected: true },
  ];
  return (
    <div style={panel}>
      <PanelHeader title="Row states" />
      <PanelList ariaLabel="Row states">
        {rows.map((r) => (
          <Item key={r.label} className={r.className} selected={r.selected} onClick={noop} media={<Icon name="terminal" size={16} />} title={r.label} description="A second line in secondary text" meta="12:04" actions={rowActions(r.label)} />
        ))}
        <Item title="Not clickable, title only" />
      </PanelList>
    </div>
  );
}

function TreeSample() {
  const [selected, setSelected] = useState('src');
  return (
    <div style={panel}>
      <PanelHeader title="Tree" subtitle="role tree, one tab stop" />
      <PanelList ariaLabel="Files" role="tree">
        {['src', 'docs', 'scripts'].map((id) => (
          <Item key={id} media={<Icon name="folder" size={16} />} title={id} selected={id === selected} onClick={() => setSelected(id)} actions={<IconButton icon="refresh" label={`Refresh ${id}`} size="sm" />} />
        ))}
      </PanelList>
    </div>
  );
}

function EmptyPanel() {
  return (
    <div style={panel}>
      <PanelHeader title="Snippets" actions={<IconButton icon="plus" label="New snippet" size="sm" />} />
      <PanelList ariaLabel="Snippets" />
      <EmptyState icon="snippet" title="No snippets yet" description="Snippets you save show up here." />
    </div>
  );
}

/** The heights of a row, and rows under a row. */
function Densities() {
  const [on, setOn] = useState(true);
  return (
    <div style={panel}>
      <PanelHeader title="Densities" />
      <PanelList ariaLabel="Densities">
        <Item title="One line" media={<Icon name="folder" size={16} />} meta="12:04" onClick={noop} />
        <Item density="two" title="Two lines beside a face" description="What it said last, or what it is doing" media={<span style={face} />} meta="12:04" onClick={noop} aria-current="true" />
        <Item density="sub" title="Under it, in line with its name" meta="12:04" onClick={noop} selected />
        <Item density="sub" title="With an icon in the column of the face" media={<Icon name="grid" size={12} />} onClick={noop} />
        <Item swapsMeta title="A narrow panel" description="Its buttons take the place of the time under the pointer" media={<Icon name="file" size={16} />} meta="2 min ago" actions={rowActions('a narrow panel', 'xs')} onClick={noop} />
        <Item swapsMeta className="is-hover" title="The same, hovered" description="Its buttons take the place of the time under the pointer" media={<Icon name="file" size={16} />} meta="2 min ago" actions={rowActions('the same', 'xs')} onClick={noop} />
        <Item density="setting" title="A setting" description="One sentence that says what it does; a long one wraps and is never cut." meta={<Switch label="A setting" checked={on} onChange={setOn} />} />
      </PanelList>
    </div>
  );
}

const FILES = ['main.ts', 'server.config.ts', 'README.md', 'a-file-with-a-name-that-nobody-wants-to-read-to-its-end.test.ts', 'styles.css', 'index.html', 'package.json', 'tokens.css', 'migrate-2026-12-29.sql'];

/** Views of one place are segments, open things are window tabs; there is no third kind. */
function TabsSamples() {
  const [view, setView] = useState('all');
  const [part, setPart] = useState('info');
  const [file, setFile] = useState(FILES[0]);
  return (
    <div style={column}>
      <Sample label="SegmentedControl tabs: views of one place">
        <div><SegmentedControl tabs ariaLabel="Chats" value={view} onChange={setView} options={[{ value: 'all', label: 'All' }, { value: 'unread', label: 'Unread', badge: 3 }]} /></div>
        <div><SegmentedControl tabs fill size="sm" ariaLabel="Agents" value={view} onChange={setView} options={[{ value: 'all', label: 'All (fill)' }, { value: 'unread', label: 'Unread', badge: 3 }]} /></div>
        <div><SegmentedControl tabs size="sm" ariaLabel="Views of the server" value={part} onChange={setPart} options={[{ value: 'info', label: 'Info', icon: 'info' }, { value: 'slow', label: 'Slow commands', badge: 12 }, { value: 'clients', label: 'Clients', badge: <Badge tone="danger">error</Badge> }]} /></div>
      </Sample>
      <Sample label="WindowTabs: open things, any number of them; the row scrolls">
        <WindowTabs ariaLabel="Open files" value={file} onChange={setFile} tabs={FILES.map((name, i) => ({ id: name, label: name, icon: 'file', badge: i === 2 ? 4 : i === 4 ? <Badge tone="danger">error</Badge> : undefined }))} />
      </Sample>
      <Sample label="pinned states: hover, focus-visible, pressed">
        <div style={{ display: 'flex', gap: 'var(--space-6)' }}>
          {['is-hover', 'is-focus', 'is-active'].map((state) => (
            <div key={state} role="tablist" aria-label={`Tab ${state}`} className="ui-window-tabs">
              <button type="button" role="tab" aria-selected="false" tabIndex={-1} className={`ui-window-tabs__tab ${state}`}>{state.slice(3)}</button>
              <button type="button" role="tab" aria-selected="true" tabIndex={-1} className={`ui-window-tabs__tab is-selected ${state}`}>selected</button>
            </div>
          ))}
        </div>
      </Sample>
    </div>
  );
}

/** A card of rows: settings, a list with something to do in each row, and rows that are buttons. */
function CardRows() {
  const [isOpen, setOpen] = useState(true);
  return (
    <div style={column}>
      <Sample label="Card rows: Item with keepsActions, ItemButton, rows under another one">
        <Card padding="rows">
          <Item density="setting" title="A setting" description="What it does." keepsActions actions={<Button>Change</Button>} />
          <ItemButton title="A row that opens a page" meta="3" onClick={noop} />
          <ItemButton title="A row that adds something" media={<Icon name="plus" size={20} />} iconRight={null} onClick={noop} />
          <ItemButton title="Advanced" aria-expanded={isOpen} aria-controls="gallery-card-rows" onClick={() => setOpen(!isOpen)} />
          {isOpen && <div id="gallery-card-rows" className="ui-card__rows"><Item density="setting" title="What stands under it" /><Item density="setting" title="And one more" /></div>}
        </Card>
      </Sample>
      <Sample label="PanelList onPage: no box, the words in line with the title over them">
        <h4 style={{ margin: 0 }}>A page</h4>
        <PanelList ariaLabel="On a page" onPage>
          <Item density="two" title="Review the changes" description="Finds real problems" onClick={noop} keepsActions actions={<Button size="sm">Add</Button>} />
          <Item density="two" title="Write release notes" description="From the commits since the last tag" onClick={noop} />
        </PanelList>
      </Sample>
    </div>
  );
}

const NARROW = 262;

/** The settings of a thing in a narrow panel: groups of rows, each row one line. */
function NarrowRows({ density }: { density: 'normal' | 'compact' }) {
  const [on, setOn] = useState(true);
  return (
    <div data-density={density} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)', boxSizing: 'border-box', width: NARROW }}>
      <RowCard label="Work">
        <ItemButton density="row" media={<Icon name="skills" size={16} />} title="Model" value="Opus 5.6" onClick={noop} />
        <ItemButton density="row" media={<Icon name="shield" size={16} />} title="Berechtigungen" value="Voller Zugriff auf alles" onClick={noop} />
        <ItemButton density="row" media={<Icon name="refresh" size={16} />} title="At the limit" value="Asks" onClick={noop} />
      </RowCard>
      <RowCard label="Day to day" count={3}>
        <ItemButton density="row" className="is-hover" media={<Icon name="calendar" size={16} />} title="Automations" value={2} onClick={noop} />
        <Item density="row" media={<Icon name="bell" size={16} />} title="Notifications" keepsActions actions={<Switch label={`Notifications (${density})`} checked={on} onChange={setOn} />} />
        <ItemButton density="row" className="is-focus" media={<Icon name="chart" size={16} />} title="Benachrichtigungseinstellungen" value="2 von 12" onClick={noop} />
        <Item density="row" media={<Icon name="folder" size={16} />} title="Folder" value="a-project-with-a-long-name" />
      </RowCard>
      <RowCard><ItemButton density="row" media={<Icon name="plus" size={16} />} title="A card without a name" iconRight={null} onClick={noop} /></RowCard>
    </div>
  );
}

const cards: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 'var(--space-4) var(--space-5)' };

/** Things to take, in a grid: one line, two lines and too many, what was just taken, and every state. */
function CardGrid({ density }: { density: 'normal' | 'compact' }) {
  const add = <Button size="sm">Add</Button>;
  return (
    <div data-density={density} style={cards}>
      <Item density="card" title="Bug hunter" description="Finds the cause of a bug and fixes it" media={<span style={face} />} onClick={noop} keepsActions actions={add} />
      <Item density="card" title="Security checker" description="Looks for holes in the defences of a project before somebody else does it" media={<ItemGlyph icon="shield" />} onClick={noop} keepsActions actions={add} />
      <Item density="card" title="Ein Name, der nicht in die Karte passt" description="A text of three lines ends after two of them, because every card of a row is as high as the others and none of them grows" media={<ItemGlyph icon="search" />} onClick={noop} keepsActions actions={add} />
      <Item density="card" className="is-hover" title="Hover" description="The fill lies over the card" media={<ItemGlyph icon="edit" />} onClick={noop} keepsActions actions={add} />
      <Item density="card" className="is-focus" title="Focus" description="One line and a soft ring" media={<ItemGlyph icon="database" />} onClick={noop} keepsActions actions={add} />
      <Item density="card" title="Just added" description="It stays where it was" media={<ItemGlyph icon="table" />} onClick={noop} meta={<><Icon name="check" size={14} />Added</>} />
    </div>
  );
}

function ListsGallery() {
  return (
    <div>
      <h3 style={heading}>Panels</h3>
      <div style={panels}>
        <Sample label="normal density"><ProjectsPanel density="normal" label="Projects" /></Sample>
        <Sample label="compact density"><ProjectsPanel density="compact" label="Projects (compact)" /></Sample>
      </div>

      <h3 style={heading}>Cards of rows, lists of a page</h3>
      <CardRows />

      <h3 style={heading}>Rows with a value in a narrow panel (RowCard)</h3>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'start', gap: 'var(--space-8)' }}>
        <Sample label="normal density"><NarrowRows density="normal" /></Sample>
        <Sample label="compact density"><NarrowRows density="compact" /></Sample>
      </div>

      <h3 style={heading}>Cards of a grid (Item density card)</h3>
      <div style={column}>
        <Sample label="normal density"><CardGrid density="normal" /></Sample>
        <Sample label="compact density"><CardGrid density="compact" /></Sample>
      </div>

      <h3 style={heading}>Rows</h3>
      <div style={panels}>
        <RowStates />
        <TreeSample />
        <EmptyPanel />
        <Densities />
      </div>

      <h3 style={heading}>Tabs</h3>
      <TabsSamples />
    </div>
  );
}

export const section: GallerySection = { id: 'lists', title: 'Lists', render: () => <ListsGallery /> };
