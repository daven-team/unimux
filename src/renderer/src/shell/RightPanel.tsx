// The one panel on the right (shared/rightPanel.ts): the tabs of the work in front, and over them the detail of one thing.
// The tabs are the icons at the edge of the window (ToolStrip.tsx), and the head has the name of the open one.
// With no room beside the work it lies over it. While a page or the left panel has its place it stays mounted, out of sight.
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import type { RightView } from '../../../shared/rightPanel';
import { ErrorBoundary, PanelFallback } from '../components/ErrorBoundary';
import { LazyScreen } from '../components/LazyScreen';
import { PanelResizeHandle, type PanelResizeProps } from '../components/PanelResizeHandle';
import { useFileStore } from '../files';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { PanelHeader } from '../ui/Panel';
import { DetailContext } from './detailContext';
import { RightStart } from './RightStart';
import { closeDetail, closeRight, dropDetailsOf, fileKey, HISTORY_SLOT, setPlaced, shrinkBrowser, useFrame, useRightPanel } from './rightPanelStore';
import { RIGHT_DETAILS, RIGHT_TABS, tabTitle, type RightTabEntry } from './rightRegistry';
import { RIGHT_PANEL_ID } from './ToolStrip';
import './rightPanel.css';

const FIELDS = 'input:not([type="checkbox"], :disabled), textarea, [contenteditable="true"], [tabindex="0"]:not([role="separator"], [role="tab"]), button:not(:disabled)';
/** The button that closes what the head names. */
const WAY_OUT = '.right-panel__close, .right-panel__back';
/** How long the first field of a tab that is still loading is waited for. */
const FOCUS_FRAMES = 40;

/** Gives the focus to the first of them that takes it: one that is not displayed (a container query) does not. */
function focusFirst(fields: Iterable<HTMLElement>): boolean {
  for (const field of fields) {
    field.focus({ preventScroll: true });
    if (document.activeElement === field) return true;
  }
  return false;
}

/** Takes in the element that a view draws into. */
function Slot({ name, onEscape }: { name: string; onEscape: (e: Event | KeyboardEvent) => void }) {
  const element = useRightPanel((st) => st.slots[name]);
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useLayoutEffect(() => {
    if (!element) return;
    box.current!.replaceChildren(element);
    setPlaced(name);
    return () => element.remove();
  }, [element, name]);
  useLayoutEffect(() => {
    // React hands the keys pressed in there to the view, not to this panel. On the box around the element this comes
    // after what a field did with its key, whichever of the two was there first.
    const around = box.current!;
    const onKey = (e: globalThis.KeyboardEvent): void => { if (e.key === 'Escape') latest.current(e); };
    around.addEventListener('keydown', onKey);
    return () => around.removeEventListener('keydown', onKey);
  }, []);
  return <div ref={box} className="right-panel__body" />;
}

function Content({ entry, slot, onEscape }: { entry: Partial<Pick<RightTabEntry, 'component' | 'load'>>; slot: string; onEscape: (e: Event | KeyboardEvent) => void }) {
  if (entry.component) return <div className="right-panel__body"><entry.component /></div>;
  if (entry.load) return <div className="right-panel__body"><LazyScreen load={entry.load} panel /></div>;
  return <Slot name={slot} onEscape={onEscape} />;
}

const setHead = (head: HTMLElement | null): void => useRightPanel.setState({ head });

/** The details of files and tables that are gone go with them. */
function useGoneWorks(): void {
  const { tr } = useI18n();
  const documents = useFileStore((st) => st.documents);
  useEffect(() => {
    const open = new Set(documents.map((d) => fileKey(d.id)));
    if (dropDetailsOf((owner) => owner.startsWith('file:') && !open.has(owner))) toast(tr('Karta zniknęła razem z niezapisanym tekstem.'), 'error');
  }, [documents]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** `resize`: absent where the panel has no width of its own to keep (a detached window). */
export function RightPanel({ resize }: { resize?: PanelResizeProps }) {
  const { tr } = useI18n();
  useGoneWorks();
  const { view, page, right, strip, over, foot } = useFrame((frame) => frame);
  const footHeight = useRightPanel((st) => (foot ? st.footHeight : 0));
  const focusSeq = useRightPanel((st) => st.focusSeq);
  const isGroupChat = useRightPanel((st) => st.isGroupChat);
  const isGrown = useRightPanel((st) => st.grown !== null && st.grown === view.detail?.owner);
  const panel = useRef<HTMLElement>(null);
  // What it held before a page took its place comes back with the work.
  const held = useRef<RightView | null>(null);
  if (page === null) held.current = view.isOpen ? view : null;
  const shown = view.isOpen ? view : held.current;
  const isShown = right > 0;

  const wantedFocus = useRef(focusSeq);
  useEffect(() => {
    if (wantedFocus.current === focusSeq || !isShown) return;
    wantedFocus.current = focusSeq;
    let frame = 0;
    const look = (left: number): void => {
      const found = (fields: string) => panel.current?.querySelectorAll<HTMLElement>(`.right-panel__content:not([hidden]) :is(${fields})`) ?? [];
      // The one that says what the tab is about, else the first.
      if (focusFirst(found('[data-first-focus]')) || focusFirst(found(FIELDS))) return;
      if (left > 0) frame = requestAnimationFrame(() => look(left - 1));
      else panel.current?.querySelector<HTMLElement>(WAY_OUT)?.focus();
    };
    look(FOCUS_FRAMES);
    return () => cancelAnimationFrame(frame);
  }, [focusSeq, isShown]);
  // Over the work the focus must not stay under the panel.
  useEffect(() => {
    if (!isShown || !over) return;
    const active = document.activeElement;
    if (!active || active === document.body || active.closest('[data-under-panel]')) panel.current?.querySelector<HTMLElement>(WAY_OUT)?.focus();
  }, [isShown, over, shown?.detail?.id, shown?.tab]);

  if (!shown) return null;
  const { detail } = shown;
  const { tab } = shown;
  const entry = tab && !detail ? RIGHT_TABS[tab] : null;
  const title = tab ? tr(tabTitle(tab, isGroupChat)) : shown.isStart ? tr('Otwórz') : '';
  const name = detail ? detail.title : title;
  const isOverTab = detail !== null && tab !== null;
  const onEscape = (e: Event | KeyboardEvent): void => {
    if (e.defaultPrevented || (!detail && !over)) return;
    e.preventDefault();
    e.stopPropagation();
    if (detail) void closeDetail(); else if (foot) shrinkBrowser(); else closeRight();
  };
  return (
    <div data-testid="right-panel-place" className={cx('right-panel-place', over && 'is-over', foot && 'is-over-chat', !isShown && 'is-aside')} style={isShown ? { width: right, ...(over && { right: strip }), ...(foot && { bottom: footHeight }) } : undefined} inert={!isShown}>
      {resize && !over && <PanelResizeHandle {...resize} />}
      <aside ref={panel} className="right-panel" data-testid="right-panel" aria-label={name}
        onKeyDown={(e) => { if (e.key === 'Escape') onEscape(e); }}>
        <PanelHeader className="right-panel__head"
          lead={isOverTab && <IconButton className="right-panel__back" icon="chevron-left" size="sm" testId="right-panel-back" label={tr('Wróć')} onClick={() => void closeDetail()} />}
          title={<span data-testid="right-panel-title" className={foot ? 'sr-only' : undefined} title={entry?.head ? undefined : name}>{entry?.head ? <entry.head /> : name}</span>}
          extra={<span ref={setHead} className="right-panel__extra" />}
          actions={<>
            {detail && RIGHT_DETAILS[detail.kind].canGrow && (
              <IconButton icon="width" size="sm" testId="right-panel-grow" label={isGrown ? tr('Mniejszy') : tr('Większy')} onClick={() => useRightPanel.setState({ grown: isGrown ? null : detail.owner })} />
            )}
            {entry?.actions && <entry.actions />}
            {/* Over a tab the way back closes the detail. */}
            {!isOverTab && <IconButton className="right-panel__close" icon="close" size="sm" testId="right-panel-close" label={tr('Zamknij')} onClick={closeRight} />}
          </>} />
        {tab && (
          <div key={tab} id={RIGHT_PANEL_ID} className="right-panel__content" role="tabpanel" aria-label={title} hidden={detail !== null}>
            <ErrorBoundary name={`right-${tab}`} fallback={(retry) => <PanelFallback retry={retry} />}><Content entry={RIGHT_TABS[tab]} slot={HISTORY_SLOT} onEscape={onEscape} /></ErrorBoundary>
          </div>
        )}
        {shown.isStart && <div className="right-panel__content" data-testid="right-start"><RightStart /></div>}
        {detail && (
          <div key={`${detail.owner}:${detail.kind}`} className="right-panel__content" data-testid="right-panel-detail" data-detail-of={detail.owner}>
            <DetailContext.Provider value={detail}>
              <ErrorBoundary name={`right-${detail.kind}`} fallback={(retry) => <PanelFallback retry={retry} />}><Content entry={RIGHT_DETAILS[detail.kind]} slot={detail.owner} onEscape={onEscape} /></ErrorBoundary>
            </DetailContext.Provider>
          </div>
        )}
      </aside>
    </div>
  );
}
