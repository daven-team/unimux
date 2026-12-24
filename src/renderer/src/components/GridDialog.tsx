import { RoleSelect } from './RoleSelect';
import { useI18n } from '../i18n';
import { useEffect, useState } from 'react';
import {
  createLayout, describeLayout, layoutForCount, layoutFromRows, MAX_COLS, MAX_ROWS, mergeRect, rowCountsOf, unmergeAll, type GridLayout,
} from '../../../shared/layout';
import { ensureShellProfile, getProfile, uid, upsertPreset } from '../../../shared/state';
import { defaultProfileId, providerEnabled, providerProgram } from '../../../shared/providers';
import { normalizeTemplateCell, TEMPLATE_LIMITS, templatesFor } from '../../../shared/gridTemplates';
import { cellSourcePatch, cellSourceValue, type SshHost } from '../../../shared/ssh';
import { isCliId, missingCli, missingClis, type CliStatusMap } from '../../../shared/cliStatus';
import { profileName, profileOptionLabel } from '../cliUi';
import type { CliKind, PresetCell } from '../../../shared/types';
import { offerInstall, openTab, showCliInstructions } from '../actions';
import { askChoice, askText, closeModal, toast, update, useStore } from '../store';
import { deleteTemplate, resolveTemplateCells, templateMenuItems } from '../templates';
import { Button, Callout, Checkbox, Dialog, IconButton, Input, NumberField, openMenu, openMenuAt, SegmentedControl, Select } from '../ui';
import './gridDialog.css';

const QUICK = [1, 2, 4, 6, 9, 12].map(layoutForCount);
const ROW_TEMPLATES = [[2, 1], [1, 2], [3, 2], [2, 3], [3, 1], [1, 3], [4, 2], [2, 2, 1]].map(layoutFromRows);

export function GridDialog({ projectId }: { projectId: string }) {
  const { tr } = useI18n();
  const s = useStore((st) => st.s);
  const project = s.projects.find((p) => p.id === projectId);
  const defaultProfile = defaultProfileId(s);
  const hosts = s.sshHosts;
  const shellProfileId = ensureShellProfile(s).profileId;
  const [layout, setLayout] = useState<GridLayout>(createLayout(2, 2));
  const [cells, setCells] = useState<PresetCell[]>(() => Array.from({ length: 20 }, () => ({ profileId: defaultProfile, worktree: false })));
  const [hover, setHover] = useState<{ c: number; r: number } | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [name, setName] = useState('');
  const [isRepo, setIsRepo] = useState<boolean | null>(null);
  const cliStatus = useStore((st) => st.ui.cliStatus);
  // The first "create" with a missing CLI only arms the banner; the second one creates the grid anyway.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (project) void window.mc.isGitRepo(project.path).then(setIsRepo);
  }, [project?.path]);
  const usedProfiles = cells.slice(0, layout.areas.length).map((cell) => getProfile(s, cell.profileId));
  // A provider that was turned off after its check starts a plain shell: no install screen, so no warning.
  const lacking = missingClis(usedProfiles, cliStatus).filter((cli) => isCliId(cli) || providerEnabled(cli, s.settings.providers?.[cli], true));
  const lackingCells = usedProfiles.filter((profile) => lacking.includes(missingCli(profile, cliStatus) ?? '')).length;
  const lackingPrograms = lacking.map((cli) => ({ cli, ...providerProgram(cli, s.settings) }));
  const lackingKey = lacking.join();
  useEffect(() => setArmed(false), [lackingKey]);

  if (!project) return null;
  const presets = templatesFor(s.presets, projectId);
  const snippets = s.snippets.filter((x) => !x.projectId || x.projectId === projectId);
  const n = layout.areas.length;

  const pickSize = (c: number, r: number) => {
    setLayout(createLayout(c, r));
    setSelected(new Set());
  };
  const setCell = (i: number, patch: Partial<PresetCell>) => setCells((cs) => cs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  /** Prompt and worktree do not apply to SSH cells (spec 10.4), so bulk changes of them skip those cells. */
  const setAllAgents = (patch: Partial<PresetCell>) => setCells((cs) => cs.map((x) => (x.sshHostId ? x : { ...x, ...patch })));
  const sourcePatch = (value: string, previous?: PresetCell): Partial<PresetCell> => cellSourcePatch(value, previous, hosts, shellProfileId);

  const merge = () => {
    const areas = [...selected].map((i) => layout.areas[i]);
    if (areas.length < 2) return;
    const col = Math.min(...areas.map((a) => a.col));
    const row = Math.min(...areas.map((a) => a.row));
    setLayout(mergeRect(layout, {
      col, row,
      colSpan: Math.max(...areas.map((a) => a.col + a.colSpan)) - col,
      rowSpan: Math.max(...areas.map((a) => a.row + a.rowSpan)) - row,
    }));
    setSelected(new Set());
  };

  const open = () => {
    if (lackingCells > 0 && !armed) { setArmed(true); return; }
    closeModal();
    if (cells.slice(0, n).some((c) => c.sshHostId)) update((st) => ensureShellProfile(st).s);
    // 1.1.1: cell folders are relative to the project root (or absolute); a missing one falls back to the root with a note.
    const tabName = name.trim() || undefined;
    void resolveTemplateCells(project.path, cells.slice(0, n)).then((resolved) => openTab(projectId, layout, resolved, tabName));
  };

  const savePreset = async () => {
    const presetName = await askText(tr('Nazwa szablonu'), name || `${describeLayout(layout)} ${cells[0].sshHostId ? tr('SSH') : profileName(getProfile(s, cells[0].profileId), tr)}`);
    if (!presetName?.trim()) return;
    const scope = await askChoice(tr('Gdzie zapisać szablon?'), tr('Szablon globalny jest dostępny we wszystkich projektach.'), [
      { label: tr("Tylko ten projekt"), value: 'project' },
      { label: tr("Globalnie"), value: 'global', primary: true },
    ]);
    if (!scope) return;
    if (s.presets.length >= TEMPLATE_LIMITS.count) { toast(tr('Osiągnięto limit szablonów ({count}). Usuń któryś, żeby zapisać nowy.', { count: TEMPLATE_LIMITS.count }), 'error'); return; }
    const saved = cells.slice(0, n).map((c) => normalizeTemplateCell(c) ?? { profileId: c.profileId, worktree: false });
    const preset = { id: uid(), name: presetName.trim().slice(0, TEMPLATE_LIMITS.name), layout, cells: saved, ...(scope === 'project' ? { projectId } : {}) };
    update((st) => upsertPreset(st, preset));
  };

  const loadPreset = (id: string) => {
    const p = s.presets.find((x) => x.id === id);
    if (!p) return;
    setLayout(p.layout);
    // A preset can name a host that was deleted since: that cell becomes a plain shell cell here.
    const known = (c: PresetCell): PresetCell => (c.sshHostId && !hosts.some((h) => h.id === c.sshHostId) ? { ...c, sshHostId: undefined } : c);
    setCells((cs) => cs.map((x, i) => (p.cells[i] ? known(p.cells[i]) : { ...x, name: undefined, prompt: undefined, dir: undefined, muted: undefined })));
    setSelected(new Set());
    if (!name.trim()) setName(p.name);
  };

  const hc = hover?.c ?? (layout.rowCounts ? 0 : layout.cols);
  const hr = hover?.r ?? (layout.rowCounts ? 0 : layout.rows);
  const rows = rowCountsOf(layout);
  const setRows = (next: number[]) => {
    setLayout(layoutFromRows(next));
    setSelected(new Set());
  };
  const setRow = (r: number, count: number) => setRows(rows.map((x, j) => (j === r ? count : x)));
  // The ready layouts: one is chosen only while the grid is exactly that layout (a merge or dragged sizes leave it).
  const current = JSON.stringify(layout);
  const isCurrent = (l: GridLayout) => JSON.stringify(l) === current;
  const chosenOf = (list: GridLayout[]) => { const l = list.find(isCurrent); return l ? describeLayout(l) : ''; };
  const optionsOf = (list: GridLayout[]) => list.map((l) => ({ value: describeLayout(l), label: describeLayout(l) }));
  const pickReady = (list: GridLayout[], value: string) => {
    const l = list.find((x) => describeLayout(x) === value);
    if (l) { setLayout(l); setSelected(new Set()); }
  };
  const agentCells = cells.slice(0, n).filter((c) => !c.sshHostId);
  const inWorktree = agentCells.filter((c) => c.worktree).length;

  return (
    <Dialog
      open
      onClose={closeModal}
      title={`${tr('Nowa siatka')} · ${project.name}`}
      size="xl"
      testId="dialog-grid"
      className="grid-dialog"
      footer={<>
        <Button testId="dialog-grid-save-template" className="grid-dialog-foot-left" onClick={() => void savePreset()}>{tr('Zapisz jako szablon…')}</Button>
        <Button testId="dialog-grid-cancel" onClick={closeModal}>{tr("Anuluj")}</Button>
        <Button testId="dialog-grid-create" variant="primary" onClick={open}>{armed && lackingCells > 0 ? tr('Utwórz mimo to ({count})', { count: n }) : tr('Otwórz siatkę ({count})', { count: n })}</Button>
      </>}
    >
      <div className="grid-dialog-ready">
        <SegmentedControl size="sm" ariaLabel={tr('Rozmiar')} value={chosenOf(QUICK)} options={optionsOf(QUICK)} onChange={(v) => pickReady(QUICK, v)} />
        <SegmentedControl size="sm" ariaLabel={tr("Rzędy o różnej liczbie komórek")} value={chosenOf(ROW_TEMPLATES)} options={optionsOf(ROW_TEMPLATES)} onChange={(v) => pickReady(ROW_TEMPLATES, v)} />
        {presets.map((p) => (
          <span key={p.id} className="grid-dialog-template">
            <Button size="sm" testId="grid-template-chip" onClick={() => loadPreset(p.id)}
              onContextMenu={(e) => { e.preventDefault(); openMenu(e.clientX, e.clientY, templateMenuItems(p, projectId)); }}
              title={`${p.projectId ? tr('Szablon projektu') : tr('Szablon globalny')} · ${describeLayout(p.layout)}\n${tr('Kliknij, aby wczytać · prawy klik: zmień nazwę, zaktualizuj, usuń')}`}>
              {p.name}
            </Button>
            <IconButton size="sm" icon="close" label={tr('Usuń szablon')} onClick={() => void deleteTemplate(p.id)} />
          </span>
        ))}
      </div>

      <div className="grid-dialog-layout">
        <div className="grid-dialog-side">
          {/* A shortcut for the pointer; the sizes above and the rows below do the same from the keyboard. */}
          <div className="grid-dialog-picker" aria-hidden="true" onMouseLeave={() => setHover(null)}>
            {Array.from({ length: MAX_ROWS }, (_, r) =>
              Array.from({ length: MAX_COLS }, (_, c) => (
                <div key={`${c}-${r}`} data-on={c < hc && r < hr ? '' : undefined}
                  onMouseEnter={() => setHover({ c: c + 1, r: r + 1 })} onClick={() => pickSize(c + 1, r + 1)} />
              )),
            )}
          </div>
          <div data-testid="dialog-grid-size" className="grid-dialog-size">{hover ? `${hover.c} × ${hover.r}` : describeLayout(layout).replace('×', ' × ')}</div>
          <div className="grid-dialog-merge">
            <Button size="sm" testId="dialog-grid-merge" disabled={selected.size < 2} onClick={merge}>{tr("Scal")}</Button>
            <Button size="sm" onClick={() => setLayout(unmergeAll(layout))}>{tr("Rozdziel")}</Button>
            <Button size="sm" onClick={() => setSelected(new Set())}>{tr("Wyczyść")}</Button>
          </div>
          <div className="grid-dialog-hint">{tr("Kliknij komórki w podglądzie, żeby zaznaczyć je do scalenia.")}</div>
          <div className="grid-dialog-rows">
            <div className="grid-dialog-label">{tr("Rzędy")}</div>
            {rows.map((count, r) => {
              const label = tr('Rząd {number}', { number: r + 1 });
              return (
                <div key={r} className="grid-dialog-row">
                  <span>{label}</span>
                  <IconButton size="sm" icon="minus" label={tr('{row}: mniej komórek', { row: label })} disabled={count <= 1} onClick={() => setRow(r, count - 1)} />
                  <NumberField size="sm" testId="dialog-grid-row-count" aria-label={label} value={count} min={1} max={MAX_COLS} onChange={(next) => setRow(r, next)} />
                  <IconButton size="sm" icon="plus" label={tr('{row}: więcej komórek', { row: label })} disabled={count >= MAX_COLS} onClick={() => setRow(r, count + 1)} />
                  <IconButton size="sm" icon="close" label={tr("Usuń rząd")} disabled={rows.length <= 1} onClick={() => setRows(rows.filter((_, j) => j !== r))} />
                </div>
              );
            })}
            {rows.length < MAX_ROWS && (
              <Button size="sm" variant="ghost" onClick={() => setRows([...rows, rows[rows.length - 1] ?? 1])}>{tr("+ dodaj rząd")}</Button>
            )}
          </div>
        </div>

        <div data-testid="dialog-grid-preview" className="grid-dialog-preview" style={{ gridTemplateColumns: `repeat(${layout.cols}, minmax(0,1fr))`, gridTemplateRows: `repeat(${layout.rows}, minmax(0,1fr))` }}>
          {layout.areas.map((a, i) => {
            const prof = getProfile(s, cells[i].profileId);
            const sshHost = cells[i].sshHostId ? hosts.find((h) => h.id === cells[i].sshHostId) : undefined;
            return (
              <button
                key={i}
                type="button"
                aria-pressed={selected.has(i)}
                style={{ gridColumn: `${a.col + 1} / span ${a.colSpan}`, gridRow: `${a.row + 1} / span ${a.rowSpan}` }}
                onClick={() => setSelected((sel) => {
                  const next = new Set(sel);
                  next.has(i) ? next.delete(i) : next.add(i);
                  return next;
                })}
              >
                <span className="grid-dialog-cell-head">
                  <span className="grid-dialog-cell-number">{i + 1}</span>
                  <span data-testid="dialog-grid-preview-name" className="grid-dialog-cell-name">{cells[i].name || sshHost?.label || tr('Komórka {number}', { number: i + 1 })}</span>
                  <span className="grid-dialog-cell-profile"><span data-user-color="" aria-hidden="true" style={{ background: prof.color }} />{cells[i].sshHostId ? tr('SSH') : profileName(prof, tr)}</span>
                </span>
                <span className="grid-dialog-cell-body">
                  {cells[i].prompt && prof.cli !== 'shell' && !cells[i].sshHostId ? (
                    <span className="grid-dialog-cell-prompt">› {cells[i].prompt}</span>
                  ) : (
                    <>
                      <span className="grid-dialog-cell-line" />
                      <span className="grid-dialog-cell-line is-short" />
                    </>
                  )}
                  {cells[i].worktree && !cells[i].sshHostId && <span className="grid-dialog-cell-worktree">⎇ worktree</span>}
                  {cells[i].dir && !cells[i].worktree && !cells[i].sshHostId && <span className="grid-dialog-cell-dir" title={cells[i].dir}>{cells[i].dir}</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid-dialog-all">
        <span className="grid-dialog-label">{tr("Komórki")}</span>
        <Select value="" aria-label={tr("profil dla wszystkich…")} onChange={(e) => e.target.value && setCells((cs) => cs.map((x) => ({ ...x, ...sourcePatch(e.target.value, x) })))}>
          <option value="">{tr("profil dla wszystkich…")}</option>
          {s.profiles.map((p) => <option key={p.id} value={p.id}>{profileOptionLabel(p, cliStatus, tr)}</option>)}
          {hosts.length > 0 && <option value="#ssh" disabled>{tr('Hosty SSH')}</option>}
          {hosts.map((h) => <option key={h.id} value={`ssh:${h.id}`}>{h.label}</option>)}
        </Select>
        {snippets.length > 0 && (
          <Button icon="snippet" iconRight="chevron-down" aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, [
            { header: tr("Prompt startowy dla wszystkich") },
            ...snippets.map((sn) => ({ id: sn.id, label: sn.name, onSelect: () => setAllAgents({ prompt: sn.text }) })),
            { separator: true as const },
            { id: 'clear', label: tr("Wyczyść prompty"), onSelect: () => setAllAgents({ prompt: undefined }) },
          ])}>
            {tr("Prompt dla wszystkich")}
          </Button>
        )}
        {isRepo && (
          <Checkbox testId="dialog-grid-worktree-all" checked={inWorktree === 0 ? false : inWorktree === agentCells.length ? true : 'mixed'}
            onChange={(worktree) => setAllAgents({ worktree })} label={tr("worktree dla wszystkich")} />
        )}
      </div>

      <div data-testid="dialog-grid-cells" className="grid-dialog-cells">
        <span className="grid-dialog-label" />
        <span className="grid-dialog-label">{tr("Nazwa")}</span>
        <span className="grid-dialog-label">{tr("Profil")}</span>
        <span className="grid-dialog-label">{tr('Rola / MCP')}</span>
        <span className="grid-dialog-label">{tr("Prompt startowy")}</span>
        <span className="grid-dialog-label" title={tr('Folder startowy: względny do katalogu projektu albo ścieżka bezwzględna')}>{tr('Folder')}</span>
        <span className="grid-dialog-label is-center">{isRepo ? 'Worktree' : ''}</span>
        {layout.areas.map((_, i) => (
          <CellRow
            key={i}
            index={i}
            cell={cells[i]}
            profiles={s.profiles}
            cliStatus={cliStatus}
            snippets={snippets}
            isRepo={!!isRepo}
            hosts={hosts}
            onChange={(patch) => setCell(i, patch)}
            onSource={(value) => setCells((cs) => cs.map((x, j) => (j === i ? { ...x, ...sourcePatch(value, x) } : x)))}
          />
        ))}
      </div>

      <Input testId="dialog-grid-name" aria-label={tr("Nazwa zakładki (opcjonalnie)")} placeholder={tr("Nazwa zakładki (opcjonalnie)")} value={name} onChange={setName}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); open(); } }} />
      {lacking.length > 0 && (
        <div role="alert">
          <Callout tone="warning" testId="dialog-grid-missing" data-state={armed ? 'armed' : undefined} actions={lackingPrograms.filter(({ vendor }) => vendor).map(({ cli, name }) => (
            <span key={cli} className="grid-dialog-missing-actions">
              <Button size="sm" variant="primary" onClick={() => offerInstall(cli)}>{tr('Zainstaluj')}{lacking.length > 1 ? ` ${name}` : ''}</Button>
              <Button size="sm" onClick={() => showCliInstructions(cli)}>{tr('Pokaż instrukcję')}{lacking.length > 1 ? ` ${name}` : ''}</Button>
            </span>
          ))}>
            {tr('Brak w systemie: {names}. Komórki ({count}) pokażą ekran instalacji zamiast terminala.', { names: [...new Set(lackingPrograms.map((p) => p.name))].join(', '), count: lackingCells })}
            {armed && <> <b>{tr('Zainstaluj albo kliknij ponownie, aby mimo to utworzyć siatkę.')}</b></>}
          </Callout>
        </div>
      )}
    </Dialog>
  );
}

function CellRow({ index, cell, profiles, hosts, cliStatus, snippets, isRepo, onChange, onSource }: {
  index: number;
  cell: PresetCell;
  profiles: Array<{ id: string; name: string; cli: CliKind }>;
  hosts: SshHost[];
  cliStatus: CliStatusMap;
  snippets: Array<{ id: string; name: string; text: string }>;
  isRepo: boolean;
  onChange: (patch: Partial<PresetCell>) => void;
  onSource: (value: string) => void;
}) {
  const { tr } = useI18n();
  const isSsh = !!cell.sshHostId;
  const isShell = isSsh || profiles.find((p) => p.id === cell.profileId)?.cli === 'shell';
  /** Names a control of the row for screen readers ("Komórka 2: Nazwa"); the column titles name it on screen. */
  const label = (column: string) => `${tr('Komórka {number}', { number: index + 1 })}: ${column}`;
  return (
    <>
      <span className="grid-dialog-cells-number">{index + 1}</span>
      <Input testId="dialog-grid-cell-name" aria-label={label(tr("Nazwa"))} placeholder={tr("np. backend")} value={cell.name ?? ''} onChange={(name) => onChange({ name })} />
      <Select testId="dialog-grid-cell-source" aria-label={label(tr("Profil"))} value={cellSourceValue(cell)} onChange={(e) => onSource(e.target.value)}>
        {profiles.map((p) => <option key={p.id} value={p.id}>{profileOptionLabel(p, cliStatus, tr)}</option>)}
        {hosts.length > 0 && <option value="#ssh" disabled>{tr('Hosty SSH')}</option>}
        {hosts.map((h) => <option key={h.id} value={`ssh:${h.id}`}>{h.label}</option>)}
      </Select>
      {isSsh ? <span /> : <RoleSelect value={cell.role} disabled={isShell} onChange={(role) => onChange({ role })} />}
      {isSsh ? <span /> : (
        <span className="grid-dialog-cells-prompt">
          <Input
            testId="dialog-grid-cell-prompt"
            aria-label={label(tr("Prompt startowy"))}
            disabled={isShell}
            placeholder={isShell ? tr("nie dotyczy PowerShella") : tr("pierwsza wiadomość dla agenta (opcjonalnie)")}
            value={isShell ? '' : (cell.prompt ?? '')}
            title={cell.prompt}
            onChange={(prompt) => onChange({ prompt })}
          />
          {!isShell && snippets.length > 0 && (
            <Button icon="snippet" iconRight="chevron-down" title={tr("Wstaw prompt")} aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, [
              { header: tr("Wstaw prompt") },
              ...snippets.map((sn) => ({ id: sn.id, label: sn.name, onSelect: () => onChange({ prompt: sn.text }) })),
            ])}>
              {tr("Prompt")}
            </Button>
          )}
        </span>
      )}
      {isSsh ? <span /> : (
        <Input testId="dialog-grid-cell-dir" aria-label={label(tr('Folder'))} placeholder={tr('katalog projektu')} value={cell.worktree ? '' : (cell.dir ?? '')} disabled={cell.worktree}
          title={cell.worktree ? tr('Komórka z worktree startuje w swoim worktree') : tr('Folder startowy: względny do katalogu projektu albo ścieżka bezwzględna')}
          onChange={(dir) => onChange({ dir: dir || undefined })} />
      )}
      <span className="grid-dialog-cells-worktree">{isRepo && !isSsh && <Checkbox testId="dialog-grid-cell-worktree" aria-label={label('Worktree')} checked={cell.worktree} onChange={(worktree) => onChange({ worktree })} />}</span>
    </>
  );
}
