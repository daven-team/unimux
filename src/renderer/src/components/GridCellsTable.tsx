/** The cells of a new grid one by one: who, its name and its first task; behind "Więcej" its folder and a copy of the files of its own. */
import { useState, type KeyboardEvent } from 'react';
import type { SshHost } from '../../../shared/ssh';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button, Checkbox, IconButton, Input, openMenuAt } from '../ui';
import { cx } from '../ui/cx';
import { isAgentCell, WhoButton, type GridCell, type WhoChoice } from './GridWho';

export interface GridCellsTableProps {
  cells: readonly GridCell[];
  projectId: string;
  hosts: readonly SshHost[];
  isRepo: boolean;
  onChange(change: (cell: GridCell, index: number) => Partial<GridCell>): void;
  onChoose(index: number, choice: WhoChoice): void;
  /** Enter in a field. */
  onSubmit(): void;
}

export function GridCellsTable({ cells, projectId, hosts, isRepo, onChange, onChoose, onSubmit }: GridCellsTableProps) {
  const { tr } = useI18n();
  const all = useStore((st) => st.s.snippets);
  const snippets = all.filter((snippet) => !snippet.projectId || snippet.projectId === projectId);
  const [hasMore, setMore] = useState(false);
  /** Terminals have no task: without an agent there is no column for it. */
  const hasTasks = cells.some(isAgentCell);
  const local = cells.filter((cell) => !cell.sshHostId);
  const copies = local.filter((cell) => cell.worktree).length;
  const set = (index: number, patch: Partial<GridCell>) => onChange((_, i) => (i === index ? patch : {}));
  /** A shell has no task, a server neither that nor a copy. */
  const setTasks = (prompt: string | undefined) => onChange((cell) => (isAgentCell(cell) ? { prompt } : {}));
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    onSubmit();
  };
  return (
    <div className="grid-cells">
      <div data-testid="dialog-grid-cells" className={cx('grid-cells-table', !hasTasks && 'no-tasks', hasMore && (isRepo ? 'has-copy' : 'has-folder'))}>
        <span />
        <span className="grid-dialog-label">{tr('Kto')}</span>
        <span className="grid-dialog-label">{tr('Nazwa')}</span>
        {hasTasks && <span className="grid-dialog-label grid-cells-task">
          <span>{tr('Zadanie')}</span>
          {snippets.length > 0 && cells.length > 1 && (
            <IconButton size="sm" icon="snippet" testId="dialog-grid-prompt-all" label={tr('Zadanie dla wszystkich')} aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, [
              { header: tr('Zadanie dla wszystkich') },
              ...snippets.map((snippet) => ({ id: snippet.id, label: snippet.name, onSelect: () => setTasks(snippet.text) })),
              { separator: true as const },
              { id: 'clear', label: tr('Wyczyść zadania'), onSelect: () => setTasks(undefined) },
            ])} />
          )}
        </span>}
        {hasMore && <span className="grid-dialog-label">{tr('Folder')}</span>}
        {hasMore && isRepo && (
          <Checkbox className="grid-cells-copy" testId="dialog-grid-worktree-all" checked={copies === 0 ? false : copies === local.length ? true : 'mixed'} label={tr('Osobna kopia')}
            onChange={(worktree) => onChange((cell) => (cell.sshHostId ? {} : { worktree }))} />
        )}
        {cells.map((cell, i) => {
          /** Names a field for screen readers ("Komórka 2: Nazwa"); the titles of the columns name it on screen. */
          const label = (column: string) => `${tr('Komórka {number}', { number: i + 1 })}: ${column}`;
          return (
            <div key={i} className="grid-cells-row">
              {/* The same number is on the cell in the preview. */}
              <span className="grid-cells-number" aria-hidden="true">{i + 1}</span>
              <WhoButton cell={cell} projectId={projectId} hosts={hosts} label={label(tr('Kto'))} testId="dialog-grid-cell-source" onChoose={(choice) => onChoose(i, choice)} />
              <Input testId="dialog-grid-cell-name" aria-label={label(tr('Nazwa'))} value={cell.name ?? ''} onChange={(name) => set(i, { name: name || undefined })} onKeyDown={onKeyDown} />
              {isAgentCell(cell) ? (
                <span className="grid-cells-task">
                  <Input testId="dialog-grid-cell-prompt" aria-label={label(tr('Zadanie'))} value={cell.prompt ?? ''} title={cell.prompt} onChange={(prompt) => set(i, { prompt: prompt || undefined })} onKeyDown={onKeyDown} />
                  {snippets.length > 0 && (
                    <IconButton icon="snippet" testId="dialog-grid-cell-snippet" label={label(tr('Wstaw z Biblioteki'))} aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, [
                      { header: tr('Wstaw z Biblioteki') },
                      ...snippets.map((snippet) => ({ id: snippet.id, label: snippet.name, onSelect: () => set(i, { prompt: snippet.text }) })),
                    ])} />
                  )}
                </span>
              ) : hasTasks && <span />}
              {hasMore && (cell.sshHostId || cell.worktree ? <span /> : (
                <Input testId="dialog-grid-cell-dir" aria-label={label(tr('Folder'))} placeholder={tr('katalog projektu')} value={cell.dir ?? ''}
                  title={tr('Folder startowy: względny do katalogu projektu albo ścieżka bezwzględna')} onChange={(dir) => set(i, { dir: dir || undefined })} onKeyDown={onKeyDown} />
              ))}
              {hasMore && isRepo && (cell.sshHostId ? <span /> : (
                <Checkbox className="grid-cells-copy" testId="dialog-grid-cell-worktree" aria-label={label(tr('Osobna kopia'))} checked={cell.worktree} onChange={(worktree) => set(i, { worktree })} />
              ))}
            </div>
          );
        })}
      </div>
      <Button variant="ghost" size="sm" icon={hasMore ? 'chevron-down' : 'chevron-right'} testId="dialog-grid-cells-more" aria-expanded={hasMore} onClick={() => setMore(!hasMore)}>{tr('Więcej')}</Button>
    </div>
  );
}
