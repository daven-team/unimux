// The Dashboard page (rail page `dashboard`, a lazy chunk): the cards agents add, in a grid of four columns. The user moves,
// resizes and removes them, and asks an agent for new ones right here. Pages of agents are further tabs, and the main one
// opens first.
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { CARD_SPANS, type Card, type CardSize, type Dashboard, type ReadOnlyCause } from '../../../shared/dashboard';
import type { MessageKey } from '../../../shared/i18n';
import { createProject } from '../actions';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Callout } from '../ui/Callout';
import { PageArt } from '../ui/PageArt';
import { PageFrame, type PageState } from '../ui/PageFrame';
import { Skeleton } from '../ui/Skeleton';
import type { TabDef } from '../ui/Tabs';
import type { MenuItem } from '../ui/types';
import { AddCard, AddCardDialog } from './AddCard';
import { CardView } from './CardView';
import { CARDS_TAB, dashboardRequests } from './dashboardRequests';
import { loadDashboard, useDashboard, useDashboardFailed, userChange } from './dashboardStore';
import { cardOwner, useOwnerNames, useOwnerRoutines, useOwnerThreads } from './owners';
import { PageView } from './PageView';
import { PausedNote, PAUSED, pauseAll, useAllPaused } from './pause';
import { projectNames } from './ProjectName';
import './dashboard.css';

export { CardView } from './CardView';
export { PageView } from './PageView';
export { refusalText } from './dashboardStore';

/** How often the ages of the cards are counted again while the page is open. */
const CLOCK_MS = 60_000;
const CARD_MIME = 'application/x-unimux-dashboard-card';

const RequestRows = lazy(() => import('./RequestRows'));
const ScriptsDialog = lazy(() => import('./ScriptsDialog').then((m) => ({ default: m.ScriptsDialog })));

const READ_ONLY_TEXT: Readonly<Partial<Record<ReadOnlyCause, MessageKey>>> = {
  newerVersion: 'Ten pulpit zapisała nowsza wersja unimux. Pokazujemy go tylko do odczytu.',
  unreadable: 'Nie udało się odczytać pliku pulpitu, więc niczego w nim nie zmieniamy.',
  noBackup: 'Plik pulpitu jest uszkodzony i nie udało się zrobić jego kopii, więc niczego w nim nie zmieniamy.',
};

/** The rows a card of this size takes; its columns follow the width of the page (data-cols in dashboard.css). */
export function cardGridStyle(size: CardSize): { gridRow: string } {
  return { gridRow: `span ${CARD_SPANS[size].rows}` };
}

/** The position to move a card to when it is dropped before or after the card at `over` (a move takes the card out first). */
export function dropPosition(from: number, over: number, after: boolean): number {
  const to = over + (after ? 1 : 0);
  return from < to ? to - 1 : to;
}

type DropSide = 'left' | 'right' | 'top' | 'bottom';

/** The edge of a card the pointer is closer to: left or right, or top or bottom of a card that fills the row. */
function dropSide(slot: Element, grid: Element, x: number, y: number): DropSide {
  const box = slot.getBoundingClientRect();
  if (box.width > grid.getBoundingClientRect().width * 0.6) return y >= box.top + box.height / 2 ? 'bottom' : 'top';
  return x >= box.left + box.width / 2 ? 'right' : 'left';
}

function CardGrid({ cards, projects, readOnly }: { cards: readonly Card[]; projects: ReadonlyMap<string, string>; readOnly: boolean }) {
  const { tr } = useI18n();
  const s = useStore((st) => st.s);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const threads = useOwnerThreads(cards);
  const nameOf = useOwnerNames(cards);
  const routines = useOwnerRoutines(cards);
  const owners = useMemo(() => cards.map((card) => cardOwner(card, s, sessionTitles, threads, tr, nameOf, routines)), [cards, s, sessionTitles, threads, tr, nameOf, routines]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);

  /** The card being dragged, and the edge it would be dropped at. */
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; side: DropSide } | null>(null);
  const endDrag = () => { setDragged(null); setDrop(null); };
  /** The card under the pointer and its closer edge; null over a gap or outside a drag of a card. */
  const targetOf = (e: DragEvent<HTMLUListElement>): { id: string; side: DropSide } | null => {
    const slot = (e.target as Element).closest<HTMLElement>('[data-card]');
    return slot ? { id: slot.dataset.card!, side: dropSide(slot, e.currentTarget, e.clientX, e.clientY) } : null;
  };
  const onDragStart = (e: DragEvent<HTMLUListElement>) => {
    const target = e.target as Element;
    const id = target.closest('.is-handle') ? target.closest<HTMLElement>('[data-card]')?.dataset.card : undefined;
    if (!id) return;
    e.dataTransfer.setData(CARD_MIME, id);
    e.dataTransfer.effectAllowed = 'move';
    setDragged(id);
  };
  const onDragOver = (e: DragEvent<HTMLUListElement>) => {
    if (!dragged) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    // Over a gap the last edge stays.
    const next = targetOf(e);
    if (next && (next.id !== drop?.id || next.side !== drop.side)) setDrop(next);
  };
  const onDrop = (e: DragEvent<HTMLUListElement>) => {
    if (!dragged) return;
    e.preventDefault();
    const target = targetOf(e) ?? drop;
    endDrag();
    const from = cards.findIndex((card) => card.id === dragged);
    const over = cards.findIndex((card) => card.id === target?.id);
    if (!target || from < 0 || over < 0 || from === over) return;
    const position = dropPosition(from, over, target.side === 'right' || target.side === 'bottom');
    if (position !== from) void userChange({ kind: 'move', id: dragged, position });
  };
  const onDragLeave = (e: DragEvent<HTMLUListElement>) => {
    if (drop && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDrop(null);
  };

  return (
    <ul className="dash-grid" aria-label={tr('Karty')} onDragStart={onDragStart} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop} onDragEnd={endDrag}>
      {cards.map((card, i) => (
        <li
          key={card.id}
          className="dash-slot"
          style={cardGridStyle(card.size)}
          data-card={card.id}
          data-cols={CARD_SPANS[card.size].cols}
          data-dragged={card.id === dragged || undefined}
          data-drop={drop?.id === card.id && card.id !== dragged ? drop.side : undefined}
        >
          <CardView card={card} ownerLabel={owners[i].label} ownerProvider={owners[i].provider} projectName={projects.get(card.projectId ?? '')} readOnly={readOnly} last={i === cards.length - 1} now={now} />
        </li>
      ))}
    </ul>
  );
}

/** The note about a damaged file was closed in this run. */
let damageNoted = false;

function DamagedNote() {
  const { tr } = useI18n();
  const [noted, setNoted] = useState(() => damageNoted);
  if (noted) return null;
  return (
    <Callout tone="info" testId="dashboard-damaged" onDismiss={() => { damageNoted = true; setNoted(true); }}>
      {tr('Plik pulpitu był uszkodzony. Kopia jest obok, zaczynamy od pustego pulpitu.')}
    </Callout>
  );
}

const pageTab = (id: string): string => `dashboard-tab-${id}`;

/** Everything the page shows of a dashboard. */
export function DashboardBody({ dashboard }: { dashboard: Dashboard }) {
  const { tr } = useI18n();
  const { cards, pages } = dashboard;
  // Chosen once: a page that becomes the main one later does not take the user away from what they read.
  const [chosen, setTab] = useState(() => pages.find((p) => p.main)?.id ?? CARDS_TAB);
  const page = pages.find((p) => p.id === chosen);
  const tab = page ? page.id : CARDS_TAB;
  const known = useStore((st) => st.s.projects);
  const activeId = useStore((st) => st.s.activeProjectId);
  // One of the list, also when the active one was just removed.
  const projectId = known.some(({ id }) => id === activeId) ? activeId : known[0]?.id ?? null;
  const projects = useMemo(() => projectNames([...cards, ...pages], known), [cards, pages, known]);
  const [dialog, setDialog] = useState<'add' | 'scripts' | null>(null);
  const closeDialog = () => setDialog(null);
  /** For screen readers: the region is always there, only its words change. */
  const [said, setSaid] = useState('');

  const readOnly = dashboard.readOnly === true;
  const readOnlyText = readOnly ? tr((dashboard.readOnlyCause && READ_ONLY_TEXT[dashboard.readOnlyCause]) ?? 'Pulpit jest teraz tylko do odczytu.') : null;
  const damaged = !readOnly && dashboard.damaged ? <DamagedNote /> : null;

  const requests = dashboardRequests.useAll();
  const hasNothing = !page && cards.length === 0 && requests.length === 0;
  // A card came while the user was writing: the field stays under the hand until the words are sent or gone.
  const draft = dashboardRequests.useDraft();
  const wasEmpty = useRef(false);
  const isEmpty = hasNothing || (!page && wasEmpty.current && draft.trim() !== '' && requests.length === 0);
  useEffect(() => { wasEmpty.current = isEmpty; }, [isEmpty]);

  // ---- the pause of every script ----

  const isPaused = useAllPaused();
  const hasScripts = cards.some((card) => card.refresh);
  const frame = useRef<HTMLElement>(null);
  const hasResumed = useRef(false);
  function pause(): void {
    pauseAll(true);
    setSaid(tr(PAUSED));
  }
  function resume(): void {
    pauseAll(false);
    setSaid(tr('Karty znów się odświeżają.'));
    hasResumed.current = true;
  }
  // The button that did it went with the note, and "..." too when it has nothing more to offer.
  useEffect(() => {
    if (isPaused || !hasResumed.current) return;
    hasResumed.current = false;
    if (!frame.current?.contains(document.activeElement)) frame.current?.querySelector<HTMLElement>('.ui-page__buttons button, textarea')?.focus({ preventScroll: true });
  });
  const paused = isPaused ? <PausedNote onResume={resume} /> : null;
  const more: MenuItem[] = [
    ...(hasScripts ? [{ id: 'scripts', label: tr('Skrypty odświeżania'), icon: 'terminal', testId: 'dashboard-scripts', onSelect: () => setDialog('scripts') } satisfies MenuItem] : []),
    ...(isPaused ? [{ id: 'resume', label: tr('Wznów odświeżanie'), icon: 'play', testId: 'dashboard-resume-all', onSelect: resume } satisfies MenuItem]
      : hasScripts ? [{ id: 'pause', label: tr('Wstrzymaj odświeżanie'), icon: 'pause', testId: 'dashboard-pause-all', onSelect: pause } satisfies MenuItem] : []),
  ];

  const tabs: TabDef[] = [
    { id: CARDS_TAB, label: tr('Karty'), icon: 'dashboard', badge: cards.length > 0 ? cards.length : undefined, testId: pageTab(CARDS_TAB) },
    ...pages.map((p): TabDef => ({ id: p.id, label: p.title, icon: p.kind === 'html' ? 'code-editor' : 'file', testId: pageTab(p.id) })),
  ];

  let state: PageState | null = null;
  if (isEmpty) {
    const art = <PageArt name="dashboard" />;
    const notes = damaged || paused ? <>{damaged}{paused}</> : undefined;
    // While nothing can be written, agents cannot add cards either: no use asking for one.
    if (readOnly) state = { kind: 'empty', title: tr('Pulpit jest pusty'), art };
    else if (!projectId) state = { kind: 'noProject', title: tr('Co chcesz mieć na oku?'), art, content: notes, action: { label: tr('Otwórz folder'), icon: 'folder', testId: 'dashboard-open-folder', onClick: () => void createProject() } };
    else state = { kind: 'empty', title: tr('Co chcesz mieć na oku?'), art, content: <>{notes}<AddCard projectId={projectId} /></> };
  }

  return (
    <>
      <div role="status" className="sr-only" data-testid="dashboard-status">{said}</div>
      <PageFrame
        ref={frame}
        className="dash-view"
        testId="dashboard-view"
        title={tr('Pulpit')}
        width="full"
        tabs={{ value: tab, tabs, onChange: setTab, ariaLabel: tr('Pulpit') }}
        state={state}
        readOnly={readOnlyText}
        primary={projectId ? { label: tr('Dodaj'), icon: 'plus', testId: 'dashboard-add', onClick: () => setDialog('add') } : undefined}
        more={more}
        moreTestId="dashboard-more"
      >
        {damaged}
        {paused}
        {requests.length > 0 && <Suspense fallback={null}><RequestRows dashboard={dashboard} tab={tab} onTab={setTab} onWords={setSaid} /></Suspense>}
        {page ? <PageView key={page.id} page={page} projectName={projects.get(page.projectId ?? '')} readOnly={readOnly} />
          : cards.length > 0 && <CardGrid cards={cards} projects={projects} readOnly={readOnly} />}
      </PageFrame>
      {dialog === 'add' && projectId && <AddCardDialog projectId={projectId} onClose={closeDialog} />}
      {dialog === 'scripts' && <Suspense fallback={null}><ScriptsDialog onClose={closeDialog} /></Suspense>}
    </>
  );
}

const LOADING = (
  <div className="dash-grid" aria-busy="true">
    {[0, 1, 2, 3].map((i) => <Skeleton key={i} height={136} radius="lg" />)}
  </div>
);

export function DashboardView() {
  const { tr } = useI18n();
  const dashboard = useDashboard();
  const failed = useDashboardFailed();
  if (dashboard) return <DashboardBody dashboard={dashboard} />;
  const state: PageState = failed ? { kind: 'error', onRetry: () => { void loadDashboard(); } } : { kind: 'loading', shape: LOADING };
  return <PageFrame className="dash-view" testId="dashboard-view" title={tr('Pulpit')} width="full" state={state} />;
}

export default DashboardView;
