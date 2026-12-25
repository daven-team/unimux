// "Czeka na Ciebie" (1.0.9): a side panel listing every cell that needs the user, across all grids and windows, longest waiting
// first (shared/waiting.ts): what it waits for (the permission and its tool, a question, an error or a limit, a finished turn
// not seen yet) and for how long. A click or Enter shows the cell (its grid, its window, the focus in its terminal); the arrows
// move along the list. The "3 min" texts follow a 30 s clock that only runs while the panel is mounted and the window shown.
import type { KeyboardEvent } from 'react';
import { cellLabel } from '../../../shared/agentWork';
import { cellOwners } from '../../../shared/detached';
import { cellShell, shownProfileName } from '../../../shared/profiles';
import { sshHeaderName } from '../../../shared/ssh';
import { getProfile } from '../../../shared/state';
import { waitAge, waitText, waitTone, type WaitingEntry } from '../../../shared/waiting';
import type { AppState, CliKind } from '../../../shared/types';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { revealWaiting, setHideMuted, useWaitClock, useWaitingCount, useWaitingEntries, useWaitingPrefs } from '../waiting';
import { Badge } from '../ui/Badge';
import { Checkbox } from '../ui/Checkbox';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { Item } from '../ui/Item';
import { ITEM_FOCUS_ATTR, PanelList, PanelToolbar } from '../ui/Panel';
import { PanelEmpty } from './PanelEmpty';
import { ProviderIcon } from './ProviderIcons';
import { StatusMark } from './StatusMark';
import './waitingPanel.css';

/** The status mark of a row's tone: a question, a failure or a finished turn (the same marks as on the cell and its tab). */
const TONE_MARK = { attention: 'ask', error: 'error', done: 'done' } as const;

interface RowInfo { label: string; place: string; agent: CliKind | 'ssh'; detached: boolean }

/** The label, the grid and project, the kind of agent and whether a detached window has the cell (also for the palette). */
export function waitingRowInfo(s: Pick<AppState, 'projects' | 'profiles' | 'settings' | 'sshHosts' | 'detachedWindows'>, entry: WaitingEntry, sessionTitles: Record<string, string>, tr: ReturnType<typeof useI18n>['tr'], owners: Map<string, string>): RowInfo | null {
  const project = s.projects.find((p) => p.id === entry.projectId);
  const tab = project?.tabs.find((t) => t.id === entry.tabId);
  const cell = tab?.cells.find((c) => c.id === entry.cellId);
  if (!project || !tab || !cell) return null;
  const profile = getProfile(s as AppState, cell.profileId);
  const host = cell.ssh ? s.sshHosts.find((h) => h.id === cell.ssh!.hostId) : undefined;
  const label = cell.ssh
    ? sshHeaderName(cell.name) || host?.label || tr('Host usunięty')
    : cellLabel(cell, sessionTitles, shownProfileName(profile, cellShell(cell, s.settings.shell), tr));
  const agent = cell.ssh ? 'ssh' : profile.cli;
  return { label, place: `${tab.name} · ${project.name}`, agent, detached: owners.has(cell.id) };
}

function AgentMark({ agent }: { agent: RowInfo['agent'] }) {
  if (agent === 'claude' || agent === 'codex') return <ProviderIcon provider={agent} size={14} />;
  return <Icon name={agent === 'ssh' ? 'server' : 'terminal'} />;
}

/** The count on the rail tile: the cells that need you, muted ones left out; nothing at zero. */
export function WaitingBadge() {
  const { tr } = useI18n();
  const count = useWaitingCount();
  if (!count) return null;
  return <Badge testId="rail-badge" className="rail-badge" aria-label={tr('Czeka na Ciebie: {n}', { n: count })}>{count > 99 ? '99+' : count}</Badge>;
}

export function WaitingPanel() {
  const { tr, language } = useI18n();
  const entries = useWaitingEntries();
  const hideMuted = useWaitingPrefs((st) => st.hideMuted);
  const projects = useStore((st) => st.s.projects);
  const profiles = useStore((st) => st.s.profiles);
  const settings = useStore((st) => st.s.settings);
  const sshHosts = useStore((st) => st.s.sshHosts);
  const detachedWindows = useStore((st) => st.s.detachedWindows);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const now = useWaitClock(entries.length > 0);
  const s = { projects, profiles, settings, sshHosts, detachedWindows };
  const owners = cellOwners(s);
  const anyMuted = projects.some((p) => p.tabs.some((t) => t.cells.some((c) => c.muted)));
  const rows = entries.flatMap((entry) => { const info = waitingRowInfo(s, entry, sessionTitles, tr, owners); return info ? [{ entry, info }] : []; });

  /** The list goes round at its ends; the other keys (Home, End, a step inside) are the PanelList's own. */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(`[${ITEM_FOCUS_ATTR}]`));
    const [from, to] = e.key === 'ArrowDown' ? [items.at(-1), items[0]] : [items[0], items.at(-1)];
    if (e.target !== from) return;
    e.preventDefault();
    to?.focus();
  };

  return (
    <div data-testid="waiting-panel" className="waiting-panel">
      {anyMuted && (
        <PanelToolbar className="waiting-toolbar">
          <Checkbox testId="waiting-filter" className="waiting-filter" checked={hideMuted} onChange={setHideMuted}
            label={<span title={tr('Komórki z wyciszonymi alertami nie są liczone w plakietce.')}>{tr('Ukryj wyciszone')}</span>} />
        </PanelToolbar>
      )}
      {!rows.length && (
        <PanelEmpty>
          <p>{tr('Nic na Ciebie nie czeka.')}</p>
          <p>{tr('Tu pojawią się komórki, które pytają, proszą o zgodę, zgłosiły błąd albo skończyły pracę i czekają, aż do nich zajrzysz.')}</p>
        </PanelEmpty>
      )}
      {!!rows.length && (
        <PanelList testId="waiting-list" className="waiting-list" ariaLabel={tr('Czeka na Ciebie')} onKeyDown={onKeyDown}>
          {rows.map(({ entry, info }) => {
            const what = waitText(entry);
            const age = waitAge(entry.since, now);
            const since = new Date(entry.since).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
            const tone = waitTone(entry.kind);
            return (
              <Item
                key={entry.cellId}
                testId={`waiting-item-${entry.cellId}`}
                data-state={entry.muted ? 'muted' : undefined}
                className={cx('waiting-row', entry.muted && 'is-muted')}
                data-cell={entry.cellId}
                onClick={() => revealWaiting(entry.cellId)}
                media={<AgentMark agent={info.agent} />}
                title={<span data-testid="waiting-name" title={info.label}>{info.label}</span>}
                description={<>
                  <span className={cx('waiting-what', entry.kind !== 'limit' && `is-${tone}`)}><StatusMark kind={entry.kind === 'limit' ? 'limit' : TONE_MARK[tone]} /><span data-testid="waiting-what">{tr(what.key, what.params)}</span></span>
                  <span data-testid="waiting-place" title={info.place}>{info.place}{info.detached ? ` · ${tr('w osobnym oknie')}` : ''}</span>
                </>}
                meta={<>
                  {entry.muted && <span role="img" className="waiting-muted" title={tr('Alerty tej komórki są wyciszone')} aria-label={tr('Alerty tej komórki są wyciszone')}><Icon name="bell-off" size={12} /></span>}
                  <span data-testid="waiting-age" title={tr('Czeka od {time}', { time: since })}>{tr(age.key, age.params)}</span>
                </>}
              />
            );
          })}
        </PanelList>
      )}
    </div>
  );
}
