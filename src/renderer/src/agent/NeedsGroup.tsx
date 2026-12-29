/** "Potrzebują Cię": the chats, cells and runs that only the user can go on with, on top of the list of agents and of the projects. In the main bundle; what draws a chat comes with the first one. */
import { lazy, Suspense, useRef, useState } from 'react';
import { factsOfCell, type NeedRow } from '../../../shared/chatList';
import { cellOwners } from '../../../shared/detached';
import { waitText } from '../../../shared/waiting';
import { ProviderIcon } from '../components/ProviderIcons';
import { waitingRowInfo } from '../components/waitingRow';
import { useI18n } from '../i18n';
import { openWorkflowRun } from '../routines/openRuns';
import { setAppMode } from '../shell/appModeActions';
import { useStore } from '../store';
import { Icon } from '../ui/Icon';
import { Item } from '../ui/Item';
import { SectionLabel } from '../ui/SectionLabel';
import { revealWaiting } from '../waiting';
import { ListRow, RowTile } from './ListRow';
import type { Needs } from './needsFeed';
import './listRow.css';

const NeedChatRow = lazy(() => import('./ChatRows').then((m) => ({ default: m.NeedChatRow })));
const CutOffRow = lazy(() => import('./CutOffRow').then((m) => ({ default: m.CutOffRow })));

/** Tells of which project something is, unless it is the active one. */
export function useInProject(): (projectId: string, text: string) => string {
  const projects = useStore((st) => st.s.projects);
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  return (projectId, text) => {
    const name = projectId === activeProjectId ? undefined : projects.find((p) => p.id === projectId)?.name;
    return name ? `${name} · ${text}` : text;
  };
}

function CellRow({ row: { cell, at }, now }: { row: Extract<NeedRow, { kind: 'cell' }>; now: number }) {
  const { tr } = useI18n();
  const inProject = useInProject();
  const wait = useStore((st) => st.ui.waits[cell.cellId]);
  const projects = useStore((st) => st.s.projects);
  const profiles = useStore((st) => st.s.profiles);
  const settings = useStore((st) => st.s.settings);
  const sshHosts = useStore((st) => st.s.sshHosts);
  const detachedWindows = useStore((st) => st.s.detachedWindows);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const s = { projects, profiles, settings, sshHosts, detachedWindows };
  const info = waitingRowInfo(s, cell, sessionTitles, tr, cellOwners(s));
  if (!info) return null;
  const said = wait && waitText(wait);
  const text = said ? tr(said.key, said.params) : info.tab;
  // The row stands a moment longer than the question.
  const { needs } = factsOfCell(cell.facts);
  return (
    <ListRow
      testId={`need-cell-${cell.cellId}`}
      media={<RowTile mark={needs ? 'ask' : undefined}>{info.agent === 'ssh' || info.agent === 'shell' ? <Icon name="terminal" /> : <ProviderIcon provider={info.agent} size={18} />}</RowTile>}
      name={info.label}
      about={`${info.tab} · ${info.project}`}
      line={{ text: inProject(cell.projectId, text), tone: needs ? 'attention' : undefined }}
      at={at}
      now={now}
      asks={needs}
      onClick={() => {
        setAppMode('cli');
        revealWaiting(cell.cellId);
      }}
    />
  );
}

/** Its page has the whole question and the buttons: nothing is decided here. */
function RunRow({ row: { run, at }, now }: { row: Extract<NeedRow, { kind: 'run' }>; now: number }) {
  const { tr } = useI18n();
  const inProject = useInProject();
  return (
    <ListRow
      testId={`need-run-${run.runId}`}
      media={<RowTile mark="ask"><Icon name="workflows" size={16} /></RowTile>}
      name={run.title || tr('Przepływ pracy')}
      line={{ text: inProject(run.projectId, run.question || tr('Czeka na zgodę')), tone: 'attention' }}
      at={at}
      now={now}
      asks
      onClick={() => openWorkflowRun(run)}
    />
  );
}

interface NeedsGroupProps {
  needs: Needs;
  now: number;
  /** So many rows show; the others wait behind a button. */
  limit: number;
  /** What that button says. */
  more: (hidden: number) => string;
}

export function NeedsGroup({ needs: { rows, count, threads, questions }, now, limit, more }: NeedsGroupProps) {
  const { tr } = useI18n();
  const [isAll, setAll] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // Those who come after them are again behind the button.
  if (isAll && rows.length <= limit) setAll(false);
  if (rows.length === 0) return null;
  const shown = isAll ? rows : rows.slice(0, limit);
  /** The keyboard goes on with the first of the others. */
  function showAll(): void {
    setAll(true);
    requestAnimationFrame(() => box.current?.querySelectorAll<HTMLElement>('.list-row')[shown.length]?.focus());
  }
  return (
    <div ref={box} role="group" aria-label={tr('Potrzebują Cię')} className="needs-group" data-testid="needs-group">
      <div aria-hidden="true"><SectionLabel count={count > 0 ? <span data-testid="needs-count">{count}</span> : null}>{tr('Potrzebują Cię')}</SectionLabel></div>
      <Suspense fallback={null}>
        {shown.map((row) => {
          switch (row.kind) {
            case 'chat': return <NeedChatRow key={row.id} row={row} threads={threads} questions={questions} now={now} />;
            case 'cutOff': return <CutOffRow key={row.id} threads={row.threads} left={row.left} now={now} />;
            case 'cell': return <CellRow key={row.id} row={row} now={now} />;
            case 'run': return <RunRow key={row.id} row={row} now={now} />;
          }
        })}
      </Suspense>
      {shown.length < rows.length && (
        <Item density="sub" className="list-sub" testId="needs-more" title={more(rows.length - shown.length)} onClick={showAll} />
      )}
    </div>
  );
}
