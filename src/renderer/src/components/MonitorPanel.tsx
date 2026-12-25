// The Monitor panel (1.0.6): what loads the computer. Every 2 s while the panel is mounted and the window visible, main takes one
// process snapshot; the app's own processes and each running cell's process tree (shell, agent, their children, the console
// host) are listed with CPU and memory, busiest first. A cell can be shown or restarted; a process of a cell's tree can be ended.
// 1.3.0: one tree of Items (a cell or the app at level 1, its processes under it), so a block folds with a click, Enter or the
// left and right arrows.
import { useEffect, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { create } from 'zustand';
import { cellLabel } from '../../../shared/agentWork';
import { formatBytes, formatCpu, MONITOR_INTERVAL_MS, type MonitorAppRow, type MonitorCell, type MonitorRow, type MonitorSample } from '../../../shared/monitor';
import { findCell, getProfile } from '../../../shared/state';
import { cellShell, shownProfileName } from '../../../shared/profiles';
import { focusCell, restartCell } from '../actions';
import { useI18n } from '../i18n';
import { askChoice, toast, useStore } from '../store';
import { useSidePanelFolded } from '../shell/railView';
import { openMenu } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Item } from '../ui/Item';
import { Meter } from '../ui/Meter';
import { PanelList } from '../ui/Panel';
import { PanelEmpty } from './PanelEmpty';
import './monitorPanel.css';

/** Samples while the panel shows; a hidden window (minimized, another app in front on macOS) and a page that took the panel's place pause it. */
function useMonitorSample(): { sample: MonitorSample | null; failed: boolean; refresh: () => void } {
  const [sample, setSample] = useState<MonitorSample | null>(null);
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  const folded = useSidePanelFolded();
  useEffect(() => {
    if (folded) return;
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
  }, [nonce, folded]);
  return { sample, failed, refresh: () => setNonce((n) => n + 1) };
}

/** The id of the app section in the collapsed set (cell ids never start with a colon, so it cannot clash). */
const APP_SECTION = ':app';

/** Folded cell blocks and the app section, kept for the session (the panel unmounts when hidden, the set stays). */
const useCollapsed = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set<string>() }));
function toggleCollapsed(id: string): void {
  const ids = new Set(useCollapsed.getState().ids);
  if (ids.has(id)) ids.delete(id); else ids.add(id);
  useCollapsed.setState({ ids });
}

/** From this CPU share on (100 is the whole machine) a number and a meter turn to the warning and the danger colour. */
const CPU_WARM = 5;
const CPU_HOT = 25;
const cpuTone = (cpu: number) => (cpu >= CPU_HOT ? 'danger' : cpu >= CPU_WARM ? 'warning' : 'neutral');

function Usage({ cpu, mem }: { cpu: number; mem: number }) {
  return (
    <>
      <span data-testid="monitor-cpu" className={cx('monitor-cpu', cpu >= CPU_HOT ? 'is-hot' : cpu >= CPU_WARM && 'is-warm')}>{formatCpu(cpu)}</span>
      <span data-testid="monitor-mem" className="monitor-mem">{formatBytes(mem)}</span>
    </>
  );
}

/** What the head row of a block (a cell, the app) shares: it folds with a click or Enter, and with the arrows like any tree. */
function foldProps(id: string, folded: boolean) {
  return {
    'aria-level': 1,
    'aria-expanded': !folded,
    onClick: () => toggleCollapsed(id),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget || e.key !== (folded ? 'ArrowRight' : 'ArrowLeft')) return;
      e.preventDefault();
      toggleCollapsed(id);
    },
  };
}

export function MonitorPanel() {
  const { tr } = useI18n();
  const { sample, failed, refresh } = useMonitorSample();
  const s = useStore((st) => st.s);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const collapsed = useCollapsed((st) => st.ids);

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
    const name = cellLabel(found.cell, sessionTitles, shownProfileName(getProfile(s, found.cell.profileId), cellShell(found.cell, s.settings.shell), tr));
    const index = found.tab.cells.findIndex((c) => c.id === cellId) + 1;
    // 1.0.7: the grid first: in a narrow panel the project name (the same for most rows) is what gets cut off.
    return { label: `${index}. ${name}`, project: `${found.tab.name} · ${found.project.name}`, session: !!found.cell.session };
  };
  const kill = async (cell: MonitorCell, row: MonitorRow, label: string) => {
    const choice = await askChoice(
      tr('Zakończyć proces {name} (PID {pid})?', { name: row.name, pid: row.pid }),
      tr('Proces zostanie zamknięty od razu, bez zapisywania. Należy do komórki {cell}.', { cell: label }),
      [{ label: tr('Zakończ proces'), value: 'kill', danger: true }],
    );
    if (choice !== 'kill') return;
    if (!(await window.mc.monitorKill(row.pid))) toast(tr('Nie zakończono procesu: już nie działa albo nie należy do komórki.'), 'error');
    refresh();
  };

  if (!sample) {
    return (
      <div className="monitor-panel" aria-busy={!failed}>
        <PanelEmpty><p>{failed ? tr('Nie udało się odczytać procesów.') : tr('Odczytuję procesy...')}</p></PanelEmpty>
      </div>
    );
  }
  const cells = sample.cells.flatMap((cell) => { const info = cellInfo(cell.cellId); return info ? [{ cell, info }] : []; });
  const appCpu = sample.app.reduce((sum, row) => sum + row.cpu, 0);
  const appMem = sample.app.reduce((sum, row) => sum + row.mem, 0);
  const appCollapsed = collapsed.has(APP_SECTION);
  const allIds = [...cells.map(({ cell }) => cell.cellId), APP_SECTION];
  const onMenu = (e: MouseEvent) => {
    // Process rows and the row buttons keep the native behaviour; the menu belongs to the background and the block headers.
    if ((e.target as HTMLElement).closest('.monitor-row, .ui-item-actions')) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY, [
      { id: 'collapse-all', label: tr('Zwiń wszystkie'), disabled: allIds.every((id) => collapsed.has(id)), onSelect: () => useCollapsed.setState({ ids: new Set([...collapsed, ...allIds]) }) },
      { id: 'expand-all', label: tr('Rozwiń wszystkie'), disabled: !allIds.some((id) => collapsed.has(id)), onSelect: () => useCollapsed.setState({ ids: new Set<string>() }) },
    ]);
  };
  const chevron = (folded: boolean) => (
    <span className={cx('monitor-chevron', folded && 'is-folded')} title={folded ? tr('Rozwiń') : tr('Zwiń')}><Icon name="chevron-down" size={12} /></span>
  );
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
        <div className="monitor-section">{tr('Komórki')}</div>
        {!cells.length && <PanelEmpty><p>{tr('Żadna komórka nie jest uruchomiona.')}</p></PanelEmpty>}
        {cells.map(({ cell, info }) => { const folded = collapsed.has(cell.cellId); return (
          <div key={cell.cellId} data-testid={`monitor-cell-${cell.cellId}`} className="monitor-cell" data-cell={cell.cellId}>
            <Item
              {...foldProps(cell.cellId, folded)}
              testId={`monitor-head-${cell.cellId}`}
              className="monitor-head"
              media={chevron(folded)}
              title={<span data-testid="monitor-label" className="monitor-cell-label" title={info.label}>{info.label}</span>}
              description={<>
                <span className="monitor-project" title={info.project}>{info.project}</span>
                <Meter size="sm" value={cell.cpu} tone={cpuTone(cell.cpu)} label="CPU" />
              </>}
              meta={<Usage cpu={cell.cpu} mem={cell.mem} />}
              actions={<>
                <IconButton icon="eye" size="sm" label={tr('Pokaż komórkę')} onClick={() => focusCell(cell.cellId)} />
                <IconButton icon="refresh" size="sm" label={tr('Uruchom ponownie')} onClick={() => { restartCell(cell.cellId, info.session ? 'resume' : 'new'); refresh(); }} />
              </>}
            />
            {!folded && cell.rows.map((row) => (
              <Item
                key={row.pid}
                testId={`monitor-row-${row.pid}`}
                className="monitor-row"
                aria-level={row.depth + 2}
                title={<span data-testid="monitor-proc" className="monitor-proc" title={`${row.name} · PID ${row.pid}`} style={{ paddingLeft: row.depth * 10 }}>{row.name}</span>}
                meta={<Usage cpu={row.cpu} mem={row.mem} />}
                // Ending the console host would take the cell's terminal with it.
                actions={/^(openconsole|conhost)(\.exe)?$/i.test(row.name) ? undefined
                  : <IconButton icon="close" size="sm" label={`${tr('Zakończ proces')} ${row.name}`} onClick={() => void kill(cell, row, info.label)} />}
              />
            ))}
          </div>
        ); })}
        <Item
          {...foldProps(APP_SECTION, appCollapsed)}
          testId="monitor-head-app"
          className="monitor-head monitor-app-head"
          media={chevron(appCollapsed)}
          title={tr('Aplikacja')}
          meta={appCollapsed ? <Usage cpu={appCpu} mem={appMem} /> : undefined}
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
