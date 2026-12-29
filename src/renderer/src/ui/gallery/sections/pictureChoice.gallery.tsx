// Gallery: picture choice. The chosen one in a form, hover and focus, and the large cards of a first screen, also at 320 px.
import { useState } from 'react';
import { Icon } from '../../Icon';
import { PictureChoice, type PictureOption } from '../../PictureChoice';
import type { GallerySection } from '../types';

type Kind = 'table' | 'server' | 'file' | 'key';
const options: PictureOption<Kind>[] = [
  { value: 'table', label: 'Tables', picture: <Icon name="table" size={20} /> },
  { value: 'server', label: 'Server', picture: <Icon name="server" size={20} /> },
  { value: 'file', label: 'File', picture: <Icon name="file" size={20} /> },
  { value: 'key', label: 'Schlüsselverwaltung', picture: <Icon name="key" size={20} /> },
];

function InForm({ name }: { name: string }) {
  const [value, setValue] = useState<Kind>('table');
  return <PictureChoice ariaLabel={name} options={options} value={value} onChange={setValue} />;
}

export const section: GallerySection = {
  id: 'picture-choice',
  title: 'Picture choice',
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--space-6)' }}>
      <div style={{ width: 420 }}><InForm name="Kind in the work" /></div>
      <div style={{ width: 288 }}><InForm name="Kind in a panel" /></div>
      <PictureChoice ariaLabel="Off" options={options} value="server" disabled onChange={() => {}} />
      <PictureChoice ariaLabel="Start" options={options} onChange={() => {}} />
      <PictureChoice ariaLabel="Five in a row, a name in two lines" options={[...options, { value: 'more', label: 'A long name of an agent', picture: <Icon name="chat" size={20} /> }]} onChange={() => {}} />
      <PictureChoice ariaLabel="Two of them, with a note" options={options.slice(0, 2).map((option) => ({ ...option, note: 'Install' }))} onChange={() => {}} />
      <div style={{ width: 320 }}><PictureChoice ariaLabel="Start in a narrow work" options={options} onChange={() => {}} /></div>
    </div>
  ),
};
