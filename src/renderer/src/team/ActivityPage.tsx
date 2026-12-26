/** What happened in the project: the tasks, the messages and what agents did with unimux itself. */
import { useMemo } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { CONTROL_ACTION } from '../../../shared/control';
import { activityDetail, activityOf } from '../../../shared/teamPanel';
import { shownTitle } from '../agent/machineLine';
import { useStore } from '../store';
import { ControlSteps } from './ControlSteps';
import { clock, Name, Page } from './parts';
import type { Team } from './useTeam';

/** Of the log of the app (1.2.8 app_*: a unimux tool of an agent; 1.3.0 agents started by agents). One without a word is not shown. */
const WORDS: Readonly<Record<string, MessageKey>> = {
  task_created: 'Nowe zadanie', task_in_progress: 'Pracuje', task_blocked: 'Zablokowane', task_completed: 'Gotowe', task_cancelled: 'Anulowane', message: 'Wiadomość',
  task_reassigned: 'Przydzielono ponownie', grid_created: 'Nowa siatka', grid_updated: 'Zmieniona siatka', grid_closed: 'Zamknięta siatka',
  agents_added: 'Więcej agentów', agent_updated: 'Zmieniony agent', snippet: 'Zapisano w Bibliotece', preset: 'Zapisano szablon',
  app_ok: 'Akcja w unimux', app_denied: 'Odmowa', app_failed: 'Nieudana akcja',
  agent_spawn: 'Agent uruchomił agenta', agent_spawn_refused: 'Odmowa uruchomienia agenta', agent_spawn_denied: 'Uruchomienie agenta odrzucone', agents_stopped: 'Zatrzymano agentów',
  [CONTROL_ACTION]: 'Sterowanie komputerem',
};
const isTold = (action: string): boolean => action in WORDS;

export function ActivityPage({ team, onBack }: { team: Team; onBack(): void }) {
  const { tr } = team;
  const events = useStore((st) => st.s.automation.events);
  const shown = useMemo(() => activityOf(events, team.project.id, 100, isTold), [events, team.project.id]);
  // An agent may have many chats: here each goes by its title.
  const who = (cellId?: string): string => {
    const thread = team.threadOf.get(cellId ?? '');
    return thread ? shownTitle(thread) || tr('Nowy czat') : team.name(cellId);
  };
  const nameOf = (cellId: string) => (team.agentOf.has(cellId) || !team.isGone(cellId) ? team.name(cellId) : undefined);
  return (
    <Page title={tr('Aktywność')} testId="team-activity" onBack={onBack}>
      <div className="team-scroll">
        {shown.length === 0 ? <p className="team-note">{tr('Brak aktywności')}</p> : (
          <ol className="team-events">
            {shown.map((event) => {
              const detail = activityDetail(event, nameOf);
              return (
                <li key={event.id} className="team-event">
                  <span className="team-who"><Name>{who(event.cellId)}</Name></span>
                  <span className="team-event-word">{tr(WORDS[event.action])}</span>
                  <time className="team-age">{clock(event.createdAt, team.language)}</time>
                  {detail && <span className="team-event-detail" title={detail}>{detail}</span>}
                  {event.action === CONTROL_ACTION && <ControlSteps id={event.id} />}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </Page>
  );
}
