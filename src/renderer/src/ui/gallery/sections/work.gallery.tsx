// Gallery: work. The rows around the work of every view: WorkHead, FootBar, TreeRow (one and two lines, every pinned state)
// and Facts, at their usual width and with long German texts at 320 px.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Button } from '../../Button';
import { Chip } from '../../Chip';
import { Facts } from '../../Facts';
import { FootBar } from '../../FootBar';
import { Icon } from '../../Icon';
import { IconButton } from '../../IconButton';
import { SearchField } from '../../SearchField';
import { TreeRow } from '../../TreeRow';
import type { MenuItem } from '../../types';
import { WorkHead } from '../../WorkHead';
import type { GallerySection } from '../types';

const NARROW = 320;
const frame: CSSProperties = { display: 'flex', flexDirection: 'column', boxSizing: 'border-box', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' };
const column: CSSProperties = { display: 'grid', gap: 'var(--space-5)', justifyItems: 'start' };
const side: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 'var(--space-6)' };

const dot = (color: string): ReactNode => <span style={{ width: 'var(--badge-dot)', height: 'var(--badge-dot)', borderRadius: '50%', background: color }} />;
const more: MenuItem[] = [{ id: 'refresh', label: 'Refresh', icon: 'refresh', shortcut: 'F5' }, { id: 'export', label: 'Export', icon: 'download' }];
const noop = () => {};
const face: ReactNode = <span style={{ width: 24, height: 24, borderRadius: 'var(--radius-sm)', background: 'var(--chart-2)' }} />;

function Frame({ width, children }: { width: number; children: ReactNode }) {
  return <div style={{ ...frame, width }}>{children}</div>;
}

function Heads() {
  const [filter, setFilter] = useState('');
  const filterOf = (label: string) => ({ label, isSet: filter !== '', field: <SearchField value={filter} onChange={setFilter} placeholder="price > 100" aria-label={label} /> });
  return (
    <>
      <Frame width={860}>
        <WorkHead mark={{ dot: 'var(--chart-3)' }} path={[{ label: 'atlas (local)', onClick: noop }, 'products']} state="Read only" filter={filterOf('Filter rows')} action={{ label: 'Row', icon: 'plus', onClick: noop }} more={more} />
        <div style={{ height: 40 }} />
        <FootBar count="1-100 of about 2,400"><IconButton icon="chevron-left" label="Previous page" size="sm" disabled /><IconButton icon="chevron-right" label="Next page" size="sm" /></FootBar>
      </Frame>
      <Frame width={860}>
        <WorkHead path={[{ label: 'Olga', media: face, onClick: noop, ariaLabel: 'Olga: settings and details' }]} detail="The prices of the spring catalogue" more={more}><Chip tone="warning" onClick={noop}>Full access</Chip></WorkHead>
        <WorkHead path={[{ label: 'Olga', media: face, pressed: true, onClick: noop }]} detail="What a press opens is open" more={more} />
      </Frame>
      <Frame width={860}>
        <WorkHead mark="database" path={['atlas (local)', 'postgres']} action={{ label: 'Run', icon: 'play', primary: true, onClick: noop }} more={more} />
        <div style={{ height: 40 }} />
        <FootBar tall count="3 changes"><Button variant="ghost">Show SQL</Button><Button variant="ghost">Undo</Button><Button variant="primary">Save changes</Button></FootBar>
      </Frame>
      <Frame width={NARROW}>
        <WorkHead mark={{ dot: 'var(--chart-1)' }} path={[{ label: 'Kundenverwaltung (Produktivsystem)', onClick: noop }, 'rechnungspositionen_archiv_2026']} state="Schreibgeschützt" action={{ label: 'Zeile hinzufügen', icon: 'plus', onClick: noop }} more={more} />
        <div style={{ height: 40 }} />
        <FootBar count="Zeilen 1-100 von ungefähr 2.400.000 gefunden"><IconButton icon="chevron-left" label="Vorherige Seite" size="sm" /><IconButton icon="chevron-right" label="Nächste Seite" size="sm" /></FootBar>
      </Frame>
      <Frame width={NARROW}>
        <WorkHead mark="file" path={['Benutzereinstellungen.de.json']} />
        <WorkHead path={[{ label: 'Prüferin der Änderungen', media: face, onClick: noop }]} detail="Die Preise des Frühjahrskatalogs" more={more}><Chip tone="warning" onClick={noop}>Voller Zugriff</Chip></WorkHead>
        <WorkHead path={[{ label: 'Codex', onClick: noop, stays: true }, { label: 'Prüferin', media: face, onClick: noop }]} detail="Die Preise des Katalogs" more={more}><Chip onClick={noop}>Opus</Chip></WorkHead>
        <div style={{ height: 40 }} />
        <FootBar tall count="3 nicht gespeicherte Änderungen"><Button variant="ghost">Rückgängig</Button><Button variant="primary">Änderungen speichern</Button></FootBar>
      </Frame>
      <Frame width={NARROW}>
        <WorkHead mark="server" path={[{ label: 'server-prod', onClick: noop }, { label: 'kunden', onClick: noop }, 'public', 'rechnungspositionen']} state="Verbunden" action={{ label: 'Hochladen', icon: 'plus', onClick: noop }} more={more} />
        <WorkHead mark={{ dot: 'var(--chart-3)' }} path={[{ label: 'atlas', onClick: noop }, 'products']} state="Schreibgeschützt" filter={filterOf('Zeilen filtern (schmal)')} more={more} />
        <WorkHead mark={{ dot: 'var(--chart-3)' }} path={[{ label: 'atlas', onClick: noop }, { label: 'public', onClick: noop }, 'products']} action={{ label: 'Zeile hinzufügen', icon: 'plus', onClick: noop }} more={more}><SearchField value={filter} onChange={setFilter} placeholder="price > 100" aria-label="Zeilen filtern" /></WorkHead>
        <WorkHead mark={{ dot: 'var(--chart-3)' }} path={[{ label: 'atlas', onClick: noop }, 'products']} state="Schreibgeschützt" action={{ label: 'Zeile hinzufügen', icon: 'plus', onClick: noop }} more={more}><SearchField value={filter} onChange={setFilter} placeholder="price > 100" aria-label="Zeilen durchsuchen" /></WorkHead>
        <WorkHead mark={{ dot: 'var(--chart-3)' }} path={[{ label: 'atlas', onClick: noop }, 'products']} action={{ label: 'Zeile hinzufügen', onClick: noop }} more={more}><SearchField value={filter} onChange={setFilter} placeholder="price > 100" aria-label="Zeilen suchen" /></WorkHead>
      </Frame>
    </>
  );
}

function Tree() {
  const [open, setOpen] = useState(true);
  const [selected, setSelected] = useState('customers');
  const row = (id: string) => ({ selected: selected === id, onClick: () => setSelected(id) });
  return (
    <div role="tree" aria-label="Databases" tabIndex={0} style={{ width: 276, padding: 'var(--space-2)', background: 'var(--surface-sidebar)' }}>
      <TreeRow depth={0} name="atlas (local)" icon={<Icon name="database" size={14} />} open={open} onToggle={() => setOpen(!open)} state={dot('var(--status-ok)')} actions={<IconButton icon="more-horizontal" label="More for atlas" size="sm" />} {...row('atlas')} />
      {open ? (
        <>
          <TreeRow depth={1} name="customers" remark="12 rows" icon={<Icon name="table" size={14} />} {...row('customers')} />
          <TreeRow depth={1} name="invoices" icon={<Icon name="table" size={14} />} state="3" {...row('invoices')} />
          <TreeRow depth={1} name="archive" icon={<Icon name="table" size={14} />} dimmed {...row('archive')} />
        </>
      ) : null}
      <TreeRow depth={0} name="hover" remark="pinned" className="is-hover" open={false} icon={<Icon name="folder" size={14} />} actions={<IconButton icon="edit" label="Rename" size="sm" />} />
      <TreeRow depth={0} name="focus" remark="pinned" focused icon={<Icon name="folder" size={14} />} />
    </div>
  );
}

const tile = <span style={{ display: 'grid', placeItems: 'center', width: 'var(--control-h-md)', height: 'var(--control-h-md)', borderRadius: 'var(--radius-sm)', background: 'var(--surface-field)' }}><Icon name="server" size={14} /></span>;

export const section: GallerySection = {
  id: 'work',
  title: 'Work: head, foot, rows, facts',
  render: () => (
    <>
      <h3 className="ui-gallery-group-title">WorkHead and FootBar</h3>
      <div style={column}><Heads /></div>
      <h3 className="ui-gallery-group-title">TreeRow</h3>
      <div style={side}>
        <Tree />
        <div role="listbox" aria-label="Hosts" tabIndex={0} style={{ width: NARROW, padding: 'var(--space-2)', background: 'var(--surface-sidebar)' }}>
          <TreeRow role="option" name="web-1" second="alice@10.0.0.4" icon={tile} state={dot('var(--status-ok)')} selected />
          <TreeRow role="option" name="web-2" second="alice@10.0.0.5" icon={tile} />
          <TreeRow role="option" name="Rechnungsarchiv der Buchhaltung" remark="Produktion" second="administratorin@rechnungsarchiv.beispielunternehmen.example" icon={tile} state="Getrennt" />
          <TreeRow role="option" name="Kundenstammdaten_mit_langem_Namen" remark="Materialisierte Sicht" icon={<Icon name="table" size={14} />} />
        </div>
      </div>
      <h3 className="ui-gallery-group-title">Facts</h3>
      <div style={side}>
        <div style={{ width: 420 }}><Facts items={[{ label: 'Model', value: 'Sonnet, medium' }, { label: 'Cost', value: '$0.42' }, { label: 'Folder', value: 'D:/work/atlas' }, { label: 'Branch', value: 'main' }, { label: 'Left out', value: null }]} /></div>
        <div style={{ width: NARROW }}><Facts items={[{ label: 'Zuletzt verwendetes Arbeitsverzeichnis', value: 'D:/Projekte/kundenverwaltung/anwendung/quelltext' }, { label: 'Verschlüsselung', value: 'TLS 1.3' }, { label: 'Kosten', value: '0,42 $' }]} /></div>
        <div style={{ width: NARROW }}><Facts longNames items={[{ label: 'total_connections_received', value: '1204' }, { label: 'role', value: 'master' }]} /></div>
      </div>
    </>
  ),
};
