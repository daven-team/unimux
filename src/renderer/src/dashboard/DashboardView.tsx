// The Dashboard page (rail page `dashboard`, a lazy chunk): the cards agents add, in a grid of four columns. The user moves,
// resizes and removes them, and asks an agent for new ones right here. Pages of agents are further tabs, and the main one
// opens first.
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { cardSpan, type Card, type Dashboard, type ReadOnlyCause } from '../../../shared/dashboard';
import type { MessageKey } from '../../../shared/i18n';
import { createProject } from '../actions';
import { useI18n } from '../i18n';
import { usePagePause, usePaused } from '../pause';
import { useStore } from '../store';
import { Callout } from '../ui/Callout';
import { PageArt } from '../ui/PageArt';
import { PageFrame, type PageState } from '../ui/PageFrame';
import { Skeleton } from '../ui/Skeleton';
import type { WindowTab } from '../ui/WindowTabs';
import type { MenuItem } from '../ui/types';
import { AddCard, AddCardDialog } from './AddCard';
import { CardView } from './CardView';
import { CARDS_TAB, dashboardRequests } from './dashboardRequests';
import { loadDashboard, useDashboard, useDashboardFailed } from './dashboardStore';
import { cardOwner, useOwnerNames, useOwnerRoutines, useOwnerThreads } from './owners';
import { PageView } from './PageView';
import { projectNames } from './ProjectName';
import { useCardDrag } from './useCardDrag';
import './dashboard.css';

export { CardView } from './CardView';
export { PageView } from './PageView';
export { refusalText } from './dashboardStore';

/** How often the ages of the cards are counted again while the page is open. */
const CLOCK_MS = 60_000;

const RequestRows = lazy(() => import('./RequestRows'));
const ScriptsDialog = lazy(() => import('./ScriptsDialog').then((m) => ({ default: m.ScriptsDialog })));

const READ_ONLY_TEXT: Readonly<Partial<Record<ReadOnlyCause, MessageKey>>> = {
  newerVersion: 'Ten pulpit zapisała nowsza wersja unimux. Pokazujemy go tylko do odczytu.',
  unreadable: 'Nie udało się odczytać pliku pulpitu, więc niczego w nim nie zmieniamy.',
  noBackup: 'Plik pulpitu jest uszkodzony i nie udało się zrobić jego kopii, więc niczego w nim nie zmieniamy.',
};

function CardGrid({ cards, projects, readOnly, say }: { cards: readonly Card[]; projects: ReadonlyMap<string, string>; readOnly: boolean; say: (text: string) => void }) {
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

  const { grid, preview, held, onPointerDown, onKeyDown } = useCardDrag(cards, readOnly, ({ cols, rows }) => say(tr('Rozmiar karty: {cols} na {rows}', { cols, rows })));

  return (
    <ul ref={grid} className="dash-grid" aria-label={tr('Karty')} onPointerDown={onPointerDown} onKeyDown={onKeyDown}>
      {cards.map((card, i) => {
        const { cols, rows } = preview?.span?.id === card.id ? preview.span : cardSpan(card);
        // A card an agent added during the drag stands last.
        const order = preview?.order && (preview.order.indexOf(card.id) + 1 || preview.order.length + 1);
        return (
          <li
            key={card.id}
            className="dash-slot"
            style={{ gridRow: `span ${rows}`, order }}
            data-card={card.id}
            data-cols={cols}
            data-held={held?.id === card.id ? held.kind : undefined}
          >
            <CardView card={card} ownerLabel={owners[i].label} ownerProvider={owners[i].provider} projectName={projects.get(card.projectId ?? '')} readOnly={readOnly} cols={cols} rows={rows} last={i === cards.length - 1} now={now} />
          </li>
        );
      })}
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

  // ---- the pause ----

  const pause = usePagePause({ place: 'dashboard', isPaused: usePaused(), say: setSaid });
  const more: MenuItem[] = [
    ...(cards.some((card) => card.refresh) ? [{ id: 'scripts', label: tr('Skrypty odświeżania'), icon: 'terminal', testId: 'dashboard-scripts', onSelect: () => setDialog('scripts') } satisfies MenuItem] : []),
    ...(pause.item ? [pause.item] : []),
  ];

  const tabs: WindowTab[] = [
    { id: CARDS_TAB, label: tr('Karty'), icon: 'dashboard', badge: cards.length > 0 ? cards.length : undefined, testId: pageTab(CARDS_TAB) },
    ...pages.map((p): WindowTab => ({ id: p.id, label: p.title, icon: p.kind === 'html' ? 'code-editor' : 'file', testId: pageTab(p.id) })),
  ];

  let state: PageState | null = null;
  if (isEmpty) {
    const art = <PageArt name="dashboard" />;
    // While nothing can be written, agents cannot add cards either: no use asking for one.
    if (readOnly) state = { kind: 'empty', title: tr('Pulpit jest pusty'), art };
    else if (!projectId) state = { kind: 'noProject', title: tr('Wybierz folder, w którym mają pracować agenci'), art, action: { label: tr('Otwórz folder'), icon: 'folder', testId: 'dashboard-open-folder', onClick: () => void createProject() } };
    else state = { kind: 'empty', title: tr('Co chcesz mieć na oku?'), art, content: <AddCard projectId={projectId} /> };
  }

  return (
    <>
      <div role="status" className="sr-only" data-testid="dashboard-status">{said}</div>
      <PageFrame
        ref={pause.frame}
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
        notice={damaged || pause.line ? <>{damaged}{pause.line}</> : undefined}
      >
        {requests.length > 0 && <Suspense fallback={null}><RequestRows dashboard={dashboard} tab={tab} onTab={setTab} onWords={setSaid} /></Suspense>}
        {page ? <PageView key={page.id} page={page} projectName={projects.get(page.projectId ?? '')} readOnly={readOnly} />
          : cards.length > 0 && <CardGrid cards={cards} projects={projects} readOnly={readOnly} say={setSaid} />}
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

/** Before the dashboard is read, and when it cannot be: the pause does not depend on it. */
function UnreadDashboard() {
  const { tr } = useI18n();
  const failed = useDashboardFailed();
  const [said, setSaid] = useState('');
  const pause = usePagePause({ place: 'dashboard', isPaused: usePaused(), say: setSaid });
  const state: PageState = failed ? { kind: 'error', onRetry: () => { void loadDashboard(); } } : { kind: 'loading', shape: LOADING };
  return (
    <>
      <div role="status" className="sr-only" data-testid="dashboard-status">{said}</div>
      <PageFrame ref={pause.frame} className="dash-view" testId="dashboard-view" title={tr('Pulpit')} width="full" state={state} more={pause.item ? [pause.item] : undefined} moreTestId="dashboard-more" notice={pause.line ?? undefined} />
    </>
  );
}

export function DashboardView() {
  const dashboard = useDashboard();
  return dashboard ? <DashboardBody dashboard={dashboard} /> : <UnreadDashboard />;
}

export default DashboardView;
