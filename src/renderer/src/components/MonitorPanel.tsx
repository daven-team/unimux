// The Monitor panel (1.0.6): what loads the computer. Every 2 s while the panel is mounted and the window visible, main takes one
// process snapshot; the app's own processes and each running cell's process tree (shell, agent, their children, the console
// host) are listed with CPU and memory, busiest first. A cell can be shown or restarted; a process of a cell's tree can be ended.
// The agents of the chats stand there the same way (agent/MonitorChats.tsx): Agent mode has them alone, CLI mode after the cells.
// 1.3.0: one tree of Items (a cell or the app at level 1, its processes under it), folded until a click, Enter or the
// right arrow opens a block.
import { lazy, Suspense, useEffect, useState, type MouseEvent } from 'react';
import { chatThreadsOf, formatBytes, formatCpu, MONITOR_INTERVAL_MS, type MonitorAppRow, type MonitorCell, type MonitorSample } from '../../../shared/monitor';
import { findCell } from '../../../shared/state';
import type { Cell } from '../../../shared/types';
import { focusCell, restartCell } from '../actions';
import { useI18n } from '../i18n';
import { cellTitle, useAgentFileNames } from '../cellNames';
import { useAppMode } from '../shell/appModeActions';
import { isTabShown, useFrame } from '../shell/rightPanelStore';
import { useStore } from '../store';
import { openMenu } from '../ui/ContextMenu';
import { IconButton } from '../ui/IconButton';
import { Item } from '../ui/Item';
import { Meter } from '../ui/Meter';
import { PanelList } from '../ui/Panel';
import { SectionLabel } from '../ui/SectionLabel';
import { blockId, Chevron, cpuTone, foldProps, MonitorBlock, Usage, useOpened } from './MonitorBlock';
import { useCellSays, useCellWord } from './CellState';
import { PanelEmpty } from './PanelEmpty';
import './monitorPanel.css';

/** Samples while the panel shows; a hidden window (minimized, another app in front on macOS) and whatever took the panel's place pause it. */
function useMonitorSample(): { sample: MonitorSample | null; failed: boolean; refresh: () => void } {
  const [sample, setSample] = useState<MonitorSample | null>(null);
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  const isShown = useFrame((frame) => isTabShown(frame, 'monitor'));
  useEffect(() => {
    if (!isShown) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    const tick = async () => {
      timer = undefined;
      if (stopped || running || document.hidden) return;
      running = true;
      const next = await window.mc.monitorSample().catch(() => null);
      running = false;
      if (stopped) return;
      if (next?.ok) { setSample(next); setFailed(false); } else setFailed(true);
      if (!document.hidden) timer = setTimeout(() => void tick(), MONITOR_INTERVAL_MS);
    };
    const onVisible = () => { if (!document.hidden && !timer) void tick(); };
    document.addEventListener('visibilitychange', onVisible);
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [nonce, isShown]);
  return { sample, failed, refresh: () => setNonce((n) => n + 1) };
}

/** The id of the app section in the set of the open blocks (cell ids never start with a colon, so it cannot clash). */
const APP_SECTION = ':app';

// Agent mode code is reached only through import(), so CLI-only users never load it.
const MonitorChats = lazy(() => import('../agent/MonitorChats'));

const CONSOLE_HOST = /^(openconsole|conhost)(\.exe)?$/i;

/** A running cell: its name, what it does now, its grid and its project. */
function CellBlock({ cell, of, label, project, onChanged }: { cell: MonitorCell; of: Cell; label: string; project: string; onChanged: () => void }) {
  const { tr } = useI18n();
  const cli = useStore((st) => st.s.profiles.find((p) => p.id === of.profileId)?.cli ?? 'shell');
  const word = useCellWord(of, useCellSays(of), cli);
  return (
    <MonitorBlock
      cell={cell}
      label={label}
      about={[word, project, of.note].filter(Boolean).join(' · ')}
      ownerText={tr('Proces zostanie zamknięty od razu, bez zapisywania. Należy do komórki {cell}.', { cell: label })}
      failedText={tr('Nie zakończono procesu: już nie działa albo nie należy do komórki.')}
      // Ending the console host would take the cell's terminal with it.
      canEnd={(row) => !CONSOLE_HOST.test(row.name)}
      onChanged={onChanged}
      actions={<>
        <IconButton icon="eye" size="xs" label={tr('Pokaż komórkę')} onClick={() => focusCell(cell.cellId)} />
        <IconButton icon="refresh" size="xs" label={tr('Uruchom ponownie')} onClick={() => { restartCell(cell.cellId, of.session ? 'resume' : 'new'); onChanged(); }} />
      </>}
    />
  );
}

export function MonitorPanel() {
  const { tr } = useI18n();
  const mode = useAppMode();
  useAgentFileNames();
  const { sample, failed, refresh } = useMonitorSample();
  const s = useStore((st) => st.s);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const opened = useOpened((st) => st.ids);

  const appLabel = (row: MonitorAppRow): string => {
    switch (row.kind) {
      case 'main': return tr('Proces główny');
      case 'renderer': return tr('Okno aplikacji');
      case 'gpu': return tr('Grafika (GPU)');
      case 'webview': return tr('Przeglądarka (WebView2)');
      case 'ptyhost': return tr('Terminale (Pty Host)');
      case 'sftphost': return tr('SFTP (SFTP Host)');
      case 'dbhost': return tr('Bazy danych (DB Host)');
      case 'utility': return tr('Usługa: {name}', { name: row.name });
      default: return tr('Proces pomocniczy: {name}', { name: row.name });
    }
  };
  const cellInfo = (cellId: string) => {
    const found = findCell(s, cellId);
    if (!found) return null;
    // The grid and the cell's number tell apart cells with the same name (three "Wiersz polecenia" cells of one project).
    const name = cellTitle(found.cell, s, sessionTitles, tr);
    const index = found.tab.cells.findIndex((c) => c.id === cellId) + 1;
    // 1.0.7: the grid first: in a narrow panel the project name (the same for most rows) is what gets cut off.
    return { of: found.cell, label: `${index}. ${name}`, project: `${found.tab.name} · ${found.project.name}` };
  };
  if (!sample) {
    return (
      <div className="monitor-panel" aria-busy={!failed}>
        <PanelEmpty><p>{failed ? tr('Nie udało się odczytać procesów.') : tr('Odczytuję procesy...')}</p></PanelEmpty>
      </div>
    );
  }
  const chats = sample.cells.filter(({ cellId }) => chatThreadsOf(cellId) !== null);
  const cells = sample.cells.flatMap((cell) => { const info = cellInfo(cell.cellId); return info ? [{ cell, info }] : []; });
  const appCpu = sample.app.reduce((sum, row) => sum + row.cpu, 0);
  const appMem = sample.app.reduce((sum, row) => sum + row.mem, 0);
  const appCollapsed = !opened.has(APP_SECTION);
  const allIds = [...cells.map(({ cell }) => cell.cellId), ...chats.map(blockId), APP_SECTION];
  const onMenu = (e: MouseEvent) => {
    // Process rows and the row buttons keep the native behaviour; the menu belongs to the background and the block headers.
    if ((e.target as HTMLElement).closest('.monitor-row, .ui-item-actions')) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY, [
      { id: 'collapse-all', label: tr('Zwiń wszystkie'), disabled: !allIds.some((id) => opened.has(id)), onSelect: () => useOpened.setState({ ids: new Set<string>() }) },
      { id: 'expand-all', label: tr('Rozwiń wszystkie'), disabled: allIds.every((id) => opened.has(id)), onSelect: () => useOpened.setState({ ids: new Set(allIds) }) },
    ]);
  };
  const chatSection = <>
    <SectionLabel className="monitor-section">{tr('Agenci')}</SectionLabel>
    {chats.length > 0
      ? <Suspense fallback={null}><MonitorChats cells={chats} onChanged={refresh} /></Suspense>
      : <PanelEmpty><p>{tr('Żaden agent nie jest uruchomiony.')}</p></PanelEmpty>}
  </>;
  return (
    <div data-testid="monitor-panel" className="monitor-panel" onContextMenu={onMenu}>
      <div className="monitor-total" title={tr('Odświeżane co 2 s, gdy panel jest otwarty. 100% to cały procesor ({cores} rdzeni logicznych).', { cores: sample.cores })}>
        <span>
          {tr('Razem: {cpu} CPU, {mem}', { cpu: formatCpu(sample.cpu), mem: formatBytes(sample.mem) })}
          {failed && <span className="monitor-stale"> · {tr('Nie udało się odczytać procesów.')}</span>}
        </span>
        <Meter size="sm" value={sample.cpu} tone={cpuTone(sample.cpu)} label="CPU" />
      </div>
      <PanelList role="tree" ariaLabel={tr('Monitor')} className="monitor-list">
        {mode === 'agent' && chatSection}
        {(mode === 'cli' || cells.length > 0) && <>
          <SectionLabel className="monitor-section">{tr('Komórki')}</SectionLabel>
          {!cells.length && <PanelEmpty><p>{tr('Żadna komórka nie jest uruchomiona.')}</p></PanelEmpty>}
          {cells.map(({ cell, info }) => (
            <CellBlock key={cell.cellId} cell={cell} {...info} onChanged={refresh} />
          ))}
        </>}
        {mode === 'cli' && chats.length > 0 && chatSection}
        <Item
          {...foldProps(APP_SECTION, appCollapsed)}
          testId="monitor-head-app"
          className="monitor-head"
          media={<Chevron folded={appCollapsed} />}
          title={<span className="monitor-cell-label">{tr('Aplikacja')}</span>}
          meta={<Usage cpu={appCpu} mem={appMem} />}
        />
        {!appCollapsed && sample.app.map((row) => (
          <Item
            key={row.pid}
            testId="monitor-app-row"
            className="monitor-row"
            aria-level={2}
            title={<span data-testid="monitor-proc" className="monitor-proc" title={`${row.name} · PID ${row.pid}`}>{appLabel(row)}</span>}
            meta={<Usage cpu={row.cpu} mem={row.mem} />}
          />
        ))}
      </PanelList>
    </div>
  );
}
