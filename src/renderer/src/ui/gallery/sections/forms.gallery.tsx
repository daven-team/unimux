// Gallery: the form controls in every size and state (Field, Input, Textarea, SearchField, NumberField, Select, Switch,
// Checkbox, SegmentedControl). Each sample is live: typing, toggling and the keyboard work as in the app.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Checkbox } from '../../Checkbox';
import { Field } from '../../Field';
import { Input } from '../../Input';
import { NumberField } from '../../NumberField';
import { SearchField } from '../../SearchField';
import { SegmentedControl } from '../../SegmentedControl';
import { Select } from '../../Select';
import { Switch } from '../../Switch';
import { Textarea } from '../../Textarea';
import type { Size } from '../../types';
import type { GallerySection } from '../types';

const SIZES: Size[] = ['sm', 'md', 'lg'];
/** The pinned states of a field: a class that pins the look, or the disabled / invalid props. */
const STATES = [
  { id: 'default', label: 'default' },
  { id: 'hover', label: 'hover', className: 'is-hover' },
  { id: 'focus', label: 'focus-visible', className: 'is-focus' },
  { id: 'invalid', label: 'invalid', invalid: true },
  { id: 'disabled', label: 'disabled', disabled: true },
] as const;

const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-6)' };
const column: CSSProperties = { display: 'grid', gap: 'var(--space-5)', maxWidth: '44ch' };
const grid: CSSProperties = { display: 'grid', gridTemplateColumns: `max-content repeat(${STATES.length}, minmax(0, 160px))`, alignItems: 'center', gap: 'var(--space-4) var(--space-6)' };
const caption: CSSProperties = { color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };
const heading: CSSProperties = { margin: 'var(--space-6) 0 var(--space-4)', color: 'var(--text-primary)', fontSize: 'var(--text-lg)', fontWeight: 'var(--weight-semibold)' };

function Caption({ children }: { children: ReactNode }) {
  return <span style={caption}>{children}</span>;
}

function InputGrid({ size }: { size: Size }) {
  const [value, setValue] = useState('Text');
  return (
    <div style={grid}>
      <span />
      {STATES.map((s) => <Caption key={s.id}>{s.label}</Caption>)}
      <Caption>Input {size}</Caption>
      {STATES.map((s) => (
        <Input
          key={s.id}
          aria-label={`Input ${size} ${s.label}`}
          size={size}
          value={value}
          onChange={setValue}
          className={'className' in s ? s.className : undefined}
          invalid={'invalid' in s ? s.invalid : undefined}
          disabled={'disabled' in s ? s.disabled : undefined}
        />
      ))}
    </div>
  );
}

function FormsGallery() {
  const [name, setName] = useState('');
  const [inline, setInline] = useState('unimux');
  const [notes, setNotes] = useState('One line\nTwo lines\nThree lines');
  const [query, setQuery] = useState('grid');
  const [emptyQuery, setEmptyQuery] = useState('');
  const [fontSize, setFontSize] = useState(13);
  const [gap, setGap] = useState(10);
  const [shell, setShell] = useState('pwsh');
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  const [checks, setChecks] = useState({ a: true, b: false });
  const [mode, setMode] = useState<'agent' | 'cli'>('cli');
  const [density, setDensity] = useState<'compact' | 'normal' | 'roomy'>('normal');
  const all = checks.a && checks.b ? true : checks.a || checks.b ? 'mixed' as const : false;
  return (
    <div>
      <h3 style={heading}>Field</h3>
      <div style={column}>
        <Field label="Project name" hint="Shown in the tab and the title bar">
          <Input value={name} onChange={setName} placeholder="My project" />
        </Field>
        <Field label="Folder" error={name ? null : 'Required'}>
          <Input value={name} onChange={setName} />
        </Field>
        <Field label="Inline row" inline hint="Label on the left, control on the right">
          <Input value={inline} onChange={setInline} size="sm" />
        </Field>
      </div>

      {SIZES.map((size) => (
        <div key={size}>
          <h3 style={heading}>Input, size {size}</h3>
          <InputGrid size={size} />
        </div>
      ))}

      <h3 style={heading}>Textarea, bare in a box that has the look of the field</h3>
      <div style={{ width: 320, padding: 'var(--space-3)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-xl)', background: 'var(--surface-card)' }}><Textarea bare autoGrow rows={1} value={notes} onChange={setNotes} aria-label="Bare" /></div>
      <h3 style={heading}>Textarea</h3>
      <div style={column}>
        <Field label="Fixed rows">
          <Textarea value={notes} onChange={setNotes} rows={3} />
        </Field>
        <Field label="Auto grow (up to 5 rows)">
          <Textarea value={notes} onChange={setNotes} rows={2} autoGrow maxRows={5} />
        </Field>
      </div>

      <h3 style={heading}>SearchField</h3>
      <div style={column}>
        <SearchField aria-label="Search with text" value={query} onChange={setQuery} placeholder="Search" />
        <SearchField aria-label="Empty search" value={emptyQuery} onChange={setEmptyQuery} placeholder="Search" />
        <SearchField aria-label="Search focus" value={query} onChange={setQuery} className="is-focus" />
        <SearchField aria-label="Search disabled" value="" onChange={() => {}} placeholder="Search" disabled />
      </div>

      <h3 style={heading}>NumberField</h3>
      <div style={row}>
        <Field label="Font size"><NumberField value={fontSize} onChange={setFontSize} min={8} max={32} unit="px" /></Field>
        <Field label="Gap (step 2)"><NumberField value={gap} onChange={setGap} min={6} max={16} step={2} unit="px" size="sm" /></Field>
        <Field label="Disabled"><NumberField value={gap} onChange={setGap} min={6} max={16} disabled /></Field>
      </div>

      <h3 style={heading}>Select</h3>
      <div style={row}>
        <Field label="Shell">
          <Select value={shell} onChange={(e) => setShell(e.target.value)}>
            <option value="pwsh">PowerShell 7</option>
            <option value="powershell">Windows PowerShell</option>
            <option value="cmd">Command Prompt</option>
            <option value="bash" disabled>Git Bash (not installed)</option>
          </Select>
        </Field>
        <Select aria-label="Select hover" value={shell} onChange={(e) => setShell(e.target.value)} className="is-hover">
          <option value="pwsh">PowerShell 7</option>
          <option value="cmd">Command Prompt</option>
        </Select>
        <Select aria-label="Select focus" value={shell} onChange={(e) => setShell(e.target.value)} className="is-focus">
          <option value="pwsh">PowerShell 7</option>
          <option value="cmd">Command Prompt</option>
        </Select>
        <Select aria-label="Select disabled" value={shell} disabled>
          <option value="pwsh">PowerShell 7</option>
        </Select>
      </div>

      <h3 style={heading}>Switch</h3>
      <div style={row}>
        <Switch label="Switch on" checked={on} onChange={setOn} />
        <Switch label="Switch off" checked={off} onChange={setOff} />
        <Switch label="Switch hover" checked={false} onChange={() => {}} className="is-hover" />
        <Switch label="Switch focus" checked onChange={() => {}} className="is-focus" />
        <Switch label="Switch disabled off" checked={false} onChange={() => {}} disabled />
        <Switch label="Switch disabled on" checked onChange={() => {}} disabled />
      </div>

      <h3 style={heading}>Checkbox</h3>
      <div style={row}>
        <Checkbox label="All" checked={all} onChange={(c) => setChecks({ a: c, b: c })} />
        <Checkbox label="First" checked={checks.a} onChange={(a) => setChecks((x) => ({ ...x, a }))} />
        <Checkbox label="Second" checked={checks.b} onChange={(b) => setChecks((x) => ({ ...x, b }))} />
        <Checkbox label="Disabled" checked onChange={() => {}} disabled />
        <Checkbox aria-label="Checkbox without a label" checked={false} onChange={() => {}} />
      </div>

      <h3 style={heading}>SegmentedControl</h3>
      <div style={row}>
        <SegmentedControl ariaLabel="Mode" value={mode} onChange={setMode} options={[{ value: 'agent', label: 'Agent', icon: 'agent' }, { value: 'cli', label: 'CLI', icon: 'terminal' }]} />
        <SegmentedControl ariaLabel="Density" size="sm" value={density} onChange={setDensity} options={[{ value: 'compact', label: 'Compact' }, { value: 'normal', label: 'Normal' }, { value: 'roomy', label: 'Roomy' }]} />
        <SegmentedControl ariaLabel="Visibility" disabled value="private" onChange={() => {}} options={[{ value: 'private', label: 'Private' }, { value: 'public', label: 'Public' }]} />
      </div>
    </div>
  );
}

export const section: GallerySection = { id: 'forms', title: 'Form controls', render: () => <FormsGallery /> };
