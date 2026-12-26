import { useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { SettingsGroup, SettingsHomeContext } from '../components/SettingRow';
import { EmptyState, IconButton, type IconName } from '../ui';

interface EntryListProps {
  entries: readonly string[];
  testId: string;
  empty: { icon: IconName; title: string };
  removeLabel: (entry: string) => string;
  onRemove: (entry: string) => void;
  children: (entry: string) => ReactNode;
}

/**
 * The entries of a list page, each with a button that takes it away. The keyboard goes on with the entry that comes up in its
 * place, after the last one with the way back.
 */
export function EntryList({ entries, testId, empty, removeLabel, onRemove, children }: EntryListProps) {
  const focusHome = useContext(SettingsHomeContext);
  const list = useRef<HTMLDivElement>(null);
  const removed = useRef<{ entry: string; index: number } | null>(null);
  useLayoutEffect(() => {
    const last = removed.current;
    if (!last || entries.includes(last.entry)) return;
    removed.current = null;
    // Somebody who went on elsewhere while it was being taken away stays there.
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const next = list.current?.querySelectorAll<HTMLElement>('button')[Math.min(last.index, entries.length - 1)];
    if (next) next.focus(); else focusHome();
  }, [entries, focusHome]);

  if (entries.length === 0) return <EmptyState icon={empty.icon} title={empty.title} />;
  return <div ref={list}>
    <SettingsGroup>
      {entries.map((entry, index) => (
        <div key={entry} className="setting-entry" data-testid={testId}>
          {children(entry)}
          <IconButton icon="trash" size="sm" label={removeLabel(entry)} onClick={() => { removed.current = { entry, index }; onRemove(entry); }} />
        </div>
      ))}
    </SettingsGroup>
  </div>;
}
