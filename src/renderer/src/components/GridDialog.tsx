/**
 * The window of a new grid: how many cells, who works in them, open. The preview is the form: a press on a cell changes who works
 * in that one. Names, tasks and own layouts wait behind their titles.
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { describeLayout, layoutForCount, type GridLayout } from '../../../shared/layout';
import { ensureShellProfile, uid, upsertPreset } from '../../../shared/state';
import { defaultProfileId } from '../../../shared/providers';
import { normalizeTemplateCell, TEMPLATE_LIMITS, templatesFor } from '../../../shared/gridTemplates';
import { cellSourcePatch } from '../../../shared/ssh';
import type { Preset } from '../../../shared/types';
import { openTab } from '../actions';
import { useI18n } from '../i18n';
import { askChoice, askText, closeModal, getS, toast, update, useStore } from '../store';
import { resolveTemplateCells, templateMenuItems } from '../templates';
import { Button, Checkbox, Dialog, openMenu } from '../ui';
import { MoreButton } from '../ui/MoreButton';
import { PictureChoice } from '../ui/PictureChoice';
import { GridCellsTable } from './GridCellsTable';
import { GridOwnLayout } from './GridOwnLayout';
import { chooseWho, isSameWho, WhoButton, WhoLabel, whoName, type GridCell, type WhoChoice } from './GridWho';
import { LayoutDrawing } from './LayoutDrawing';
import './gridDialog.css';

const COUNTS = ['1', '2', '3', '4', '6', '9'] as const;
const DRAWN = COUNTS.map((count) => ({ count, layout: layoutForCount(Number(count)) }));
const MOST_CELLS = 20;
/** How many cells the last grid had: only one of the drawn layouts, a template and its tasks never come back by themselves. */
const LAST_COUNT = 'mc-grid-count-v1';

const lastCount = (): string => {
  const last = localStorage.getItem(LAST_COUNT);
  return COUNTS.find((count) => count === last) ?? '4';
};

/** A title that opens what only few people look for. */
function Fold({ title, testId, onToggle, children }: { title: string; testId: string; onToggle?: (isOpen: boolean) => void; children: ReactNode }) {
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  const toggle = () => { setOpen(!isOpen); onToggle?.(!isOpen); };
  return (
    <div className="grid-dialog-fold">
      <Button variant="ghost" icon={isOpen ? 'chevron-down' : 'chevron-right'} aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} testId={testId} onClick={toggle}>{title}</Button>
      {isOpen && <div id={id}>{children}</div>}
    </div>
  );
}

export function GridDialog({ projectId }: { projectId: string }) {
  const { tr } = useI18n();
  const project = useStore((st) => st.s.projects.find((p) => p.id === projectId));
  const isActive = useStore((st) => st.s.activeProjectId === projectId);
  const hosts = useStore((st) => st.s.sshHosts);
  const profiles = useStore((st) => st.s.profiles);
  const presets = useStore((st) => st.s.presets);
  const [layout, setLayout] = useState<GridLayout>(() => layoutForCount(Number(lastCount())));
  const [all, setAll] = useState<GridCell[]>(() => Array.from({ length: MOST_CELLS }, () => ({ profileId: defaultProfileId(getS()), worktree: false })));
  const [template, setTemplate] = useState<Preset | null>(null);
  /** The cells marked to become one, while the own layout is open. */
  const [marked, setMarked] = useState<ReadonlySet<number> | null>(null);
  const [isRepo, setIsRepo] = useState(false);
  const path = project?.path;
  useEffect(() => {
    if (path !== undefined) void window.mc.isGitRepo(path).then(setIsRepo, () => undefined);
  }, [path]);

  if (!project) return null;
  const cells = all.slice(0, layout.areas.length);
  const shown = JSON.stringify(layout);
  const templates = templatesFor(presets, projectId).sort((a, b) => a.name.localeCompare(b.name));
  // Renamed or removed while the window is open.
  const loaded = template && presets.find((p) => p.id === template.id);
  const drawn = loaded ? undefined : DRAWN.find((ready) => JSON.stringify(ready.layout) === shown);
  const same = cells.every((cell) => isSameWho(cell, cells[0])) ? cells[0] : null;

  const changeLayout = (next: GridLayout) => {
    setLayout(next);
    setMarked((now) => now && new Set());
  };
  const pickCount = (count: string) => {
    setTemplate(null);
    changeLayout(layoutForCount(Number(count)));
  };
  const setCells = (change: (cell: GridCell, index: number) => Partial<GridCell>) => setAll((now) => now.map((cell, i) => ({ ...cell, ...change(cell, i) })));
  const starts = (choice: WhoChoice, cell: GridCell): Partial<GridCell> => {
    const shell = ensureShellProfile(getS()).profileId;
    const source = choice.kind === 'host' ? `ssh:${choice.hostId}` : choice.profileId;
    const own = choice.kind === 'agent' ? choice : undefined;
    return { ...cellSourcePatch(source, cell, hosts, shell), agentRef: own?.agentRef, agentName: own?.name };
  };
  const setWho = (index: number | null, choice: WhoChoice) => setCells((cell, i) => (index === null || index === i ? starts(choice, cell) : {}));

  const load = (chosen: Preset) => {
    setTemplate(chosen);
    changeLayout(chosen.layout);
    // A template can name a host that was deleted since: that cell becomes a plain shell cell here.
    setAll(all.map((cell, i): GridCell => {
      const saved = chosen.cells[i];
      if (!saved) return { profileId: cell.profileId, worktree: false };
      return saved.sshHostId && !hosts.some((host) => host.id === saved.sshHostId) ? { ...saved, sshHostId: undefined } : { ...saved };
    }));
  };

  const open = () => {
    if (drawn) localStorage.setItem(LAST_COUNT, drawn.count);
    closeModal();
    if (cells.some((cell) => cell.sshHostId)) update((st) => ensureShellProfile(st).s);
    // 1.1.1: cell folders are relative to the project root (or absolute); a missing one falls back to the root with a note.
    void resolveTemplateCells(project.path, cells).then((resolved) => openTab(projectId, layout, resolved, loaded?.name));
  };

  const save = async () => {
    const name = await askText(tr('Nazwa szablonu'), loaded?.name ?? `${describeLayout(layout)} ${whoName(cells[0], hosts, profiles)}`);
    if (!name?.trim()) return;
    const scope = await askChoice(tr('Gdzie zapisać szablon?'), tr('Szablon globalny jest dostępny we wszystkich projektach.'), [
      { label: tr('Tylko ten projekt'), value: 'project' },
      { label: tr('Globalnie'), value: 'global', primary: true },
    ]);
    if (!scope) return;
    if (getS().presets.length >= TEMPLATE_LIMITS.count) { toast(tr('Osiągnięto limit szablonów ({count}). Usuń któryś, żeby zapisać nowy.', { count: TEMPLATE_LIMITS.count }), 'error'); return; }
    const saved = cells.map((cell) => normalizeTemplateCell(cell) ?? { profileId: cell.profileId, worktree: false });
    const preset: Preset = { id: uid(), name: name.trim().slice(0, TEMPLATE_LIMITS.name), layout, cells: saved, ...(scope === 'project' ? { projectId } : {}) };
    update((st) => upsertPreset(st, preset));
  };

  const mark = (index: number, isMarked: boolean) => setMarked((now) => {
    const next = new Set(now);
    if (isMarked) next.add(index); else next.delete(index);
    return next;
  });

  return (
    <Dialog
      open
      onClose={closeModal}
      title={isActive ? tr('Nowa siatka') : `${tr('Nowa siatka')} · ${project.name}`}
      size="lg"
      testId="dialog-grid"
      className="grid-dialog"
      footer={<>
        <MoreButton className="grid-dialog-more" testId="dialog-grid-more" items={[
          { id: 'save', label: tr('Zapisz jako szablon…'), testId: 'dialog-grid-save-template', onSelect: () => void save() },
          ...(loaded ? [{ separator: true as const }, ...templateMenuItems(loaded, projectId)] : []),
        ]} />
        <Button testId="dialog-grid-cancel" onClick={closeModal}>{tr('Anuluj')}</Button>
        <Button testId="dialog-grid-create" variant="primary" onClick={open}>{tr('Otwórz siatkę')}</Button>
      </>}
    >
      <PictureChoice className="grid-dialog-counts" testId="dialog-grid-counts" ariaLabel={tr('Ile komórek')} value={drawn?.count ?? ''} onChange={pickCount}
        options={DRAWN.map((ready) => ({ value: ready.count as string, label: ready.count, picture: <LayoutDrawing layout={ready.layout} />, testId: `dialog-grid-count-${ready.count}` }))} />

      {templates.length > 0 && (
        <div className="grid-dialog-templates" role="group" aria-label={tr('Szablony')}>
          {templates.map((p) => (
            <Button key={p.id} variant="ghost" className="grid-dialog-template" testId="grid-template-chip" title={p.name} aria-pressed={loaded?.id === p.id} onClick={() => load(p)}
              onContextMenu={(e) => { e.preventDefault(); openMenu(e.clientX, e.clientY, templateMenuItems(p, projectId)); }}>
              <LayoutDrawing layout={p.layout} width={24} /><span className="grid-dialog-template-name">{p.name}</span>
            </Button>
          ))}
        </div>
      )}

      <div className="grid-dialog-who">
        <span className="grid-dialog-label" aria-hidden="true">{tr('Kto')}</span>
        <WhoButton size="lg" cell={same} projectId={projectId} hosts={hosts} label={tr('Kto')} testId="dialog-grid-who" onChoose={(choice) => setWho(null, choice)} />
      </div>

      <div data-testid="dialog-grid-preview" className="grid-dialog-preview" style={{ gridTemplateColumns: `repeat(${layout.cols}, minmax(0,1fr))`, gridTemplateRows: `repeat(${layout.rows}, minmax(0,1fr))` }}>
        {layout.areas.map((area, i) => {
          const cell = cells[i];
          const who = whoName(cell, hosts, profiles);
          const number = tr('Komórka {number}', { number: i + 1 });
          const isMarked = marked?.has(i) ?? false;
          return (
            <div key={i} className="grid-dialog-tile" data-marked={isMarked ? '' : undefined} style={{ gridColumn: `${area.col + 1} / span ${area.colSpan}`, gridRow: `${area.row + 1} / span ${area.rowSpan}` }}>
              <Button variant="ghost" className="grid-dialog-cell" testId="dialog-grid-cell" aria-haspopup="menu" aria-label={`${number}: ${[cell.name, who].filter(Boolean).join(', ')}`} title={cell.prompt}
                onClick={(e) => void chooseWho(e.currentTarget, cell, projectId, (choice) => setWho(i, choice))}>
                <WhoLabel cell={cell} hosts={hosts} name={cell.name} />
                {cell.prompt && !cell.sshHostId && <span className="grid-dialog-cell-task">{cell.prompt}</span>}
              </Button>
              {marked && <Checkbox className="grid-dialog-mark" testId="dialog-grid-mark" aria-label={tr('Zaznacz: {name}', { name: number })} checked={isMarked} onChange={(on) => mark(i, on)} />}
            </div>
          );
        })}
      </div>

      <div className="grid-dialog-folds">
        <Fold title={tr('Nazwy i zadania')} testId="dialog-grid-names">
          <GridCellsTable cells={cells} projectId={projectId} hosts={hosts} isRepo={isRepo} onChange={setCells} onChoose={setWho} onSubmit={open} />
        </Fold>
        <Fold title={tr('Własny układ')} testId="dialog-grid-own" onToggle={(isOpen) => setMarked(isOpen ? new Set() : null)}>
          <GridOwnLayout layout={layout} marked={marked ?? new Set()} onChange={changeLayout} />
        </Fold>
      </div>
    </Dialog>
  );
}
