import { useI18n } from '../i18n';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { areaRects, type GridLayout } from '../../../shared/layout';
import { spotlightRects } from '../../../shared/spotlight';
import { activeProject, activeTab, getProfile, setTabLayout } from '../../../shared/state';
import { swapCellSlots } from '../actions';
import { playCellMotion } from '../gridMotion';
import { update, useStore } from '../store';
import { programName } from '../cellNames';
import { sshHeaderName } from '../../../shared/ssh';
import { useCellDrag, type DragContext } from './useCellDrag';
import { CellView } from './CellView';
import { CellFallback, ErrorBoundary } from './ErrorBoundary';
import { NoProject, ProjectPage } from './StartPage';
import { skipFirstChoice } from '../shell/firstStart';
import { areaStyle, FULL_AREA, GridDividers } from './GridDividers';
import { requestAttach } from '../detach';
import { detachedId } from '../windowRole';
import type { AppState } from '../../../shared/types';
import { Button } from '../ui/Button';
import { useCellGap } from '../appearanceHooks';
import './grid.css';
import './startScreen.css';

/** The detached window of a grid, seen from the main window (a detached window draws its own grid). */
const detachedOfGridIn = (s: AppState, tabId: string): string | null =>
  detachedId !== null ? null : (s.detachedWindows ?? []).find((w) => w.target.kind === 'grid' && w.target.tabId === tabId)?.id ?? null;

// Memoized and fed by narrow selectors: a change elsewhere in the state (snippets, settings, another project) or a
// re-render of the app (a side panel being resized) does not re-render the grid and its cells.
export const GridView = memo(function GridView() {
  const { tr } = useI18n();
  const project = useStore((st) => activeProject(st.s));
  const maximized = useStore((st) => st.ui.maximizedCellId);
  const spotlight = useStore((st) => st.ui.spotlightCellId);
  const gap = useCellGap();
  const tab = activeTab(project);
  const away = useStore((st) => (tab ? detachedOfGridIn(st.s, tab.id) : null));
  const [preview, setPreview] = useState<{ tabId: string; layout: GridLayout } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const cellOrder = tab ? tab.cells.map((c) => c.id).join() : '';
  const { drag, ghostRef, onHeadPointerDown, cancel } = useCellDrag(
    (): DragContext | null => (tab && gridRef.current
      ? { grid: gridRef.current, ids: tab.cells.map((c) => c.id), rects: areaRects(tab.layout) }
      : null),
    swapCellSlots,
  );
  const dragProfile = useStore((st) => {
    const moving = drag && activeTab(activeProject(st.s))?.cells.find((c) => c.id === drag.id);
    return moving ? getProfile(st.s, moving.profileId) : undefined;
  });
  // The ghost names the cell as its header does: an SSH cell after its host, a shell after the shell it really runs.
  const dragName = useStore((st) => {
    const moving = drag && activeTab(activeProject(st.s))?.cells.find((c) => c.id === drag.id);
    if (!moving) return undefined;
    if (moving.ssh) return sshHeaderName(moving.name) || st.s.sshHosts.find((h) => h.id === moving.ssh!.hostId)?.label;
    return programName(moving, st.s.profiles, st.s.settings.shell, tr);
  });
  const dragTitle = useStore((st) => {
    const moving = drag && activeTab(activeProject(st.s))?.cells.find((c) => c.id === drag.id);
    return moving?.session ? st.ui.sessionTitles[moving.session.id] : undefined;
  });

  // A drag belongs to one grid: leaving the tab or project, or maximizing a cell, aborts it.
  useEffect(() => { cancel(); }, [cancel, project?.id, tab?.id, maximized, spotlight]);

  useEffect(() => { if (tab) skipFirstChoice(); }, [tab]);

  // Cells that changed slots slide from their old position (see gridMotion.ts).
  useLayoutEffect(() => { playCellMotion(); }, [cellOrder]);

  if (!project) return <NoProject />;
  if (!tab) return <ProjectPage project={project} />;

  // 1.0.6: a grid in its own window is never drawn here (its terminals are that window's).
  if (away) {
    return (
      <div data-testid="start-screen" className="start-screen">
        <div className="start-screen-body">
          <h2>{tab.name}</h2>
          <p>{tr('Ta siatka jest w osobnym oknie.')}</p>
          <div className="start-screen-actions">
            <Button variant="primary" onClick={() => window.mc.detach.focus(away)}>{tr('Pokaż okno')}</Button>
            <Button onClick={() => requestAttach(away)}>{tr('Przypnij z powrotem')}</Button>
          </div>
        </div>
      </div>
    );
  }

  const maxCell = maximized ? tab.cells.find((c) => c.id === maximized) : undefined;
  const layout = preview?.tabId === tab.id ? preview.layout : tab.layout;
  // One large and the rest beside it is a way to look at the grid: nothing of it is dragged or resized meanwhile.
  const large = tab.cells.length > 1 ? tab.cells.findIndex((c) => c.id === spotlight) : -1;
  const rects = large < 0 ? areaRects(layout) : spotlightRects(layout, large);
  const canDrag = !maxCell && large < 0 && tab.cells.length > 1;
  const dragged = drag ? tab.cells.find((c) => c.id === drag.id) : undefined;
  const targetIndex = drag?.target ? tab.cells.findIndex((c) => c.id === drag.target) : -1;
  const draggedLabel = dragged && (dragged.name ?? dragTitle ?? dragName);
  return (
    <div ref={gridRef} data-testid={`grid-view-${tab.id}`} className={`grid ${preview ? 'resizing' : ''} ${drag ? 'dragging' : ''}`}>
      {tab.cells.map((cell, i) => {
        if (maxCell && cell.id !== maxCell.id) return null;
        const rect = rects[i] ?? rects[rects.length - 1];
        const style = maxCell || !rect ? FULL_AREA : areaStyle(rect);
        // One cell that fails to draw keeps its box with a retry; the other cells and its terminal are unaffected.
        return <ErrorBoundary key={cell.id} name="cell" fallback={(retry) => <CellFallback style={style} retry={retry} />}>
          <CellView cell={cell} index={i} style={style} maximized={!!maxCell}
            dragSource={drag?.id === cell.id} onHeadPointerDown={canDrag ? onHeadPointerDown : undefined} />
        </ErrorBoundary>;
      })}
      {targetIndex >= 0 && rects[targetIndex] && (
        <div className="cell-drop-target" style={areaStyle(rects[targetIndex])}><span>{tr('Zamień miejscami')}</span></div>
      )}
      {dragged && (
        <div className="cell-ghost" ref={ghostRef}>
          <span className="cell-ghost-chip" style={{ background: dragProfile?.color }} />
          <b>{tab.cells.indexOf(dragged) + 1}</b>
          <span className="cell-ghost-name">{draggedLabel}</span>
        </div>
      )}
      {!maxCell && large < 0 && tab.cells.length > 1 && (
        <GridDividers
          layout={layout}
          gap={gap}
          onPreview={(next) => setPreview(next && { tabId: tab.id, layout: next })}
          onCommit={(next) => update((st) => setTabLayout(st, project.id, tab.id, next))}
        />
      )}
    </div>
  );
});
