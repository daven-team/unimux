// The Dashboard page (rail page `dashboard`, a lazy chunk): the cards agents add, in a grid of four columns. The user moves,
// resizes and removes them; nothing is added by hand, so an empty dashboard shows what to ask an agent for. Pages of agents
// are further tabs, and the main one opens first.
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { CARD_SPANS, type Card, type CardSize, type Dashboard, type Page, type ReadOnlyCause } from '../../../shared/dashboard';
import type { MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { openSettings } from '../settings/openSettings';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { EmptyState } from '../ui/EmptyState';
import { IconButton } from '../ui/IconButton';
import { Skeleton } from '../ui/Skeleton';
import { Tabs, type TabDef } from '../ui/Tabs';
import { toast } from '../ui/Toast';
import { CardView } from './CardView';
import { loadDashboard, useDashboard, useDashboardFailed, userChange } from './dashboardStore';
import { cardOwner, useOwnerNames, useOwnerRoutines, useOwnerThreads } from './owners';
import { PageView } from './PageView';
import { projectNames } from './ProjectName';
import './dashboard.css';

export { CardView } from './CardView';
export { PageView } from './PageView';
export { refusalText } from './dashboardStore';

/** How often the ages of the cards are counted again while the page is open. */
const CLOCK_MS = 60_000;
const CARD_MIME = 'application/x-unimux-dashboard-card';
const CARDS_TAB = 'cards';
const NO_PAGES: readonly Page[] = [];

const EXAMPLES: readonly MessageKey[] = [
  'Dodaj na pulpit kartę z liczbą otwartych PR-ów w tym projekcie, odświeżaną co godzinę',
  'Pokaż na pulpicie wykres moich commitów z ostatnich 14 dni',
  'Zrób stronę pulpitu z podsumowaniem architektury projektu',
];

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

function NoCards() {
  const { tr } = useI18n();
  const copy = (text: string) => {
    window.mc.clipboardWrite(text);
    toast({ tone: 'ok', text: tr('Skopiowano') });
  };
  return (
    <EmptyState
      className="dash-empty"
      icon="dashboard"
      title={tr('Pulpit jest pusty')}
      description={tr('Karty dodają agenci. Poproś agenta w czacie albo w komórce, na przykład:')}
      actions={
        <ul className="dash-examples">
          {EXAMPLES.map((key, i) => (
            <li key={key} className="dash-example" data-testid={`dashboard-example-${i + 1}`}>
              <span className="dash-example-text">{tr(key)}</span>
              <IconButton icon="copy" label={tr('Kopiuj prośbę')} size="sm" onClick={() => copy(tr(key))} />
            </li>
          ))}
        </ul>
      }
    />
  );
}

function Head({ count = 0, pages = NO_PAGES, tab = CARDS_TAB, onTab }: { count?: number; pages?: readonly Page[]; tab?: string; onTab?: (id: string) => void }) {
  const { tr } = useI18n();
  return (
    <header className="dash-head">
      <h1 className="dash-title">{tr('Pulpit')}</h1>
      <Tabs
        className="dash-tabs"
        ariaLabel={tr('Pulpit')}
        value={tab}
        tabs={[
          { id: CARDS_TAB, label: tr('Karty'), icon: 'dashboard', badge: count > 0 ? count : undefined, testId: 'dashboard-tab-cards' },
          ...pages.map((page): TabDef => ({ id: page.id, label: page.title, icon: page.kind === 'html' ? 'code-editor' : 'file', testId: `dashboard-tab-${page.id}` })),
        ]}
        onChange={(id) => onTab?.(id)}
      />
      <Button className="dash-scripts" variant="ghost" size="sm" icon="terminal" testId="dashboard-scripts" onClick={() => openSettings('dashboard')}>{tr('Skrypty')}</Button>
    </header>
  );
}

/** The note about a damaged file was closed in this run. */
let damageNoted = false;

function Notes({ dashboard }: { dashboard: Dashboard }) {
  const { tr } = useI18n();
  const [noted, setNoted] = useState(() => damageNoted);
  if (dashboard.readOnly) {
    const cause = dashboard.readOnlyCause && READ_ONLY_TEXT[dashboard.readOnlyCause];
    const tone = dashboard.readOnlyCause === 'unreadable' || dashboard.readOnlyCause === 'noBackup' ? 'warning' : 'info';
    return <Callout tone={tone} testId="dashboard-read-only">{tr(cause ?? 'Pulpit jest teraz tylko do odczytu.')}</Callout>;
  }
  if (!dashboard.damaged || noted) return null;
  return (
    <Callout tone="warning" testId="dashboard-damaged" onDismiss={() => { damageNoted = true; setNoted(true); }}>
      {tr('Plik pulpitu był uszkodzony. Kopia jest obok, zaczynamy od pustego pulpitu.')}
    </Callout>
  );
}

/** Everything the page shows of a dashboard. */
export function DashboardBody({ dashboard }: { dashboard: Dashboard }) {
  const { cards, pages } = dashboard;
  const readOnly = dashboard.readOnly === true;
  // Chosen once: a page that becomes the main one later does not take the user away from what they read.
  const [tab, setTab] = useState(() => pages.find((p) => p.main)?.id ?? CARDS_TAB);
  const page = pages.find((p) => p.id === tab);
  const known = useStore((st) => st.s.projects);
  const projects = useMemo(() => projectNames([...cards, ...pages], known), [cards, pages, known]);
  return (
    <>
      <Head count={cards.length} pages={pages} tab={page ? page.id : CARDS_TAB} onTab={setTab} />
      <Notes dashboard={dashboard} />
      {/* While nothing can be written, agents cannot add cards either: no use telling the user to ask for one. */}
      {page ? <PageView key={page.id} page={page} projectName={projects.get(page.projectId ?? '')} readOnly={readOnly} /> : cards.length > 0 ? <CardGrid cards={cards} projects={projects} readOnly={readOnly} /> : readOnly ? null : <NoCards />}
    </>
  );
}

function Loading() {
  return (
    <>
      <Head />
      <div className="dash-grid" aria-busy="true">
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} height={136} radius="lg" />)}
      </div>
    </>
  );
}

export function DashboardView() {
  const { tr } = useI18n();
  const dashboard = useDashboard();
  const failed = useDashboardFailed();
  return (
    <div className="dash-view" data-testid="dashboard-view">
      {dashboard ? <DashboardBody dashboard={dashboard} /> : failed ? (
        <EmptyState
          icon="warning"
          title={tr('Nie udało się wczytać tego widoku.')}
          actions={<Button testId="dashboard-retry" onClick={() => { void loadDashboard(); }}>{tr('Spróbuj ponownie')}</Button>}
        />
      ) : <Loading />}
    </div>
  );
}

export default DashboardView;
