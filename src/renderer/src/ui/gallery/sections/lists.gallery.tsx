// Gallery: lists. A whole panel (PanelHeader with a subtitle and actions, PanelToolbar with a search field, a listbox of
// Items with media, descriptions, meta badges and row actions) in normal and compact density, every row state pinned
// (hover, focus, pressed, selected), a list and a tree, an empty list, and Tabs with icons, badges and pinned states.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Badge } from '../../Badge';
import { EmptyState } from '../../EmptyState';
import { Icon } from '../../Icon';
import { IconButton } from '../../IconButton';
import { Item } from '../../Item';
import { PanelHeader, PanelList, PanelToolbar } from '../../Panel';
import { SearchField } from '../../SearchField';
import { Tabs } from '../../Tabs';
import type { GallerySection } from '../types';

const panels: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(var(--dialog-w-sm), 1fr))', alignItems: 'start', gap: 'var(--space-6)' };
const panel: CSSProperties = { display: 'flex', flexDirection: 'column', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-lg)', background: 'var(--surface-sidebar)', minWidth: 0 };
const column: CSSProperties = { display: 'grid', gap: 'var(--space-5)', justifyItems: 'stretch' };
const sample: CSSProperties = { display: 'grid', gap: 'var(--space-2)' };
const caption: CSSProperties = { color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };
const heading: CSSProperties = { margin: 'var(--space-6) 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };

const PROJECTS = [
  { id: 'atlas', name: 'Atlas', path: 'D:/work/atlas', cells: 4 },
  { id: 'harbor', name: 'Harbor', path: 'D:/work/harbor-service-with-a-long-folder-name', cells: 1 },
  { id: 'lumen', name: 'Lumen', path: '~/code/lumen', cells: 0 },
  { id: 'quill', name: 'Quill', path: '~/code/quill', cells: 2 },
];

function Sample({ label, children }: { label: string; children: ReactNode }) {
  return <div style={sample}><span style={caption}>{label}</span>{children}</div>;
}

const rowActions = (name: string) => (
  <>
    <IconButton icon="edit" label={`Rename ${name}`} size="sm" />
    <IconButton icon="close" label={`Close ${name}`} size="sm" />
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

const TAB_SETS = [
  { label: 'text', tabs: [{ id: 'all', label: 'All' }, { id: 'open', label: 'Open' }, { id: 'done', label: 'Done' }] },
  { label: 'icons and badges', tabs: [{ id: 'threads', label: 'Threads', icon: 'threads' as const, badge: '3' }, { id: 'agents', label: 'Agents', icon: 'agent' as const }, { id: 'usage', label: 'Usage', icon: 'usage' as const, badge: <Badge tone="warning" dot>limit</Badge> }] },
  { label: 'many tabs (scrolls)', tabs: ['Overview', 'Sessions', 'Providers', 'Accounts', 'Limits', 'History', 'Exports', 'Advanced', 'Diagnostics'].map((l) => ({ id: l.toLowerCase(), label: l })) },
];

function TabsSamples() {
  const [values, setValues] = useState<string[]>(TAB_SETS.map((s) => s.tabs[0].id));
  return (
    <div style={column}>
      {TAB_SETS.map((set, i) => (
        <Sample key={set.label} label={set.label}>
          <Tabs ariaLabel={`Tabs: ${set.label}`} value={values[i]} tabs={set.tabs} onChange={(id) => setValues((v) => v.map((x, j) => (j === i ? id : x)))} />
        </Sample>
      ))}
      <Sample label="pinned states: hover, focus-visible, pressed">
        <div style={{ display: 'flex', gap: 'var(--space-6)' }}>
          {['is-hover', 'is-focus', 'is-active'].map((state) => (
            <div key={state} role="tablist" aria-label={`Tab ${state}`} className="ui-tabs">
              <button type="button" role="tab" aria-selected="false" tabIndex={-1} className={`ui-tabs__tab ${state}`}><span className="ui-tabs__label">{state.slice(3)}</span></button>
              <button type="button" role="tab" aria-selected="true" tabIndex={-1} className={`ui-tabs__tab is-selected ${state}`}><span className="ui-tabs__label">selected</span></button>
            </div>
          ))}
        </div>
      </Sample>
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

      <h3 style={heading}>Rows</h3>
      <div style={panels}>
        <RowStates />
        <TreeSample />
        <EmptyPanel />
      </div>

      <h3 style={heading}>Tabs</h3>
      <TabsSamples />
    </div>
  );
}

export const section: GallerySection = { id: 'lists', title: 'Lists', render: () => <ListsGallery /> };
