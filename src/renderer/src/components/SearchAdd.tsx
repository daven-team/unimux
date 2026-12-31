import type { Ref } from 'react';
import { useI18n } from '../i18n';
import { IconButton } from '../ui/IconButton';
import { SearchField } from '../ui/SearchField';
import './searchAdd.css';

export interface SearchAddProps {
  value: string;
  onChange: (value: string) => void;
  searchTestId: string;
  searchRef?: Ref<HTMLInputElement>;
  /** The plus: what it makes, and how. */
  add: { label: string; testId: string; onClick: () => void };
}

/** The row over a list: the search in it, and the plus that makes one more of what it has. It stands over what scrolls and stays where it is. */
export function SearchAdd({ value, onChange, searchTestId, searchRef, add }: SearchAddProps) {
  const { tr } = useI18n();
  return (
    <div className="search-add">
      <SearchField round ref={searchRef} className="search-add__field" testId={searchTestId} value={value} onChange={onChange} placeholder={tr('Szukaj')} aria-label={tr('Szukaj')} />
      <IconButton variant="primary" icon="plus" label={add.label} testId={add.testId} onClick={add.onClick} />
    </div>
  );
}
