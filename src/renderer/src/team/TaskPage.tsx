/** One task: who does it and how it goes, the result, what was asked. */
import { isClosedTask, taskPrompt, type AgentTask } from '../../../shared/automation';
import { taskReason } from '../../../shared/conductor';
import { openPrerequisites, reassignInput, resultText, type StuckAgent } from '../../../shared/teamPanel';
import { focusCell } from '../actions';
import { Button } from '../ui/Button';
import type { MenuItem } from '../ui/types';
import { Age, clock, DeafAgent, doingOf, DownAgent, Mark, Name, Page, State, taskTime } from './parts';
import type { Team } from './useTeam';

export function TaskPage({ team, task, onBack, onOpen }: { team: Team; task: AgentTask; onBack(): void; onOpen(taskId: string): void }) {
  const { tr, busy, paused } = team;
  const isOpen = !isClosedTask(task);
  const agent = team.agentOf.get(task.cellId);
  const doing = doingOf(task, team);
  const stuck = team.stuck.get(task.id);
  const down: StuckAgent | null = stuck && stuck.kind !== 'waiting' ? { cellId: task.cellId, kind: stuck.kind, code: stuck.code, taskIds: [task.id] } : null;
  const before = openPrerequisites(task, team.tasks);
  const { result } = task;
  const isWaiting = isOpen && task.delivery === 'pending';
  const more: MenuItem[] = [
    { id: 'copy-prompt', label: tr('Kopiuj prompt'), testId: 'team-copy-prompt', onSelect: () => team.copy(isOpen ? taskPrompt(task) : task.prompt, 'Skopiowano. Wklej do wybranego agenta.') },
    ...(isWaiting ? [{ id: 'deliver', label: tr('Wyślij ponownie'), testId: 'team-deliver', disabled: busy || paused, onSelect: () => void team.run('deliver_task', { taskId: task.id }) }] : []),
    ...(!isOpen && agent?.cell.role ? [{ id: 'again', label: tr('Przydziel ponownie'), testId: 'team-assign-again', disabled: busy || paused, onSelect: () => void team.run('create_task', reassignInput(task)) }] : []),
    ...(isOpen ? [{ separator: true as const }, { id: 'cancel', label: tr('Anuluj zadanie'), testId: 'team-cancel', danger: true, disabled: busy, onSelect: () => void team.cancel([task.id]) }] : []),
    ...(team.removable(task) ? [{ separator: true as const }, { id: 'remove', label: tr('Usuń'), testId: 'team-remove', danger: true, disabled: busy, onSelect: () => void team.remove('task', [task.id]).then((ok) => { if (ok) onBack(); }) }] : []),
  ];
  return (
    <Page title={task.title} testId="team-detail" more={more} onBack={onBack}>
      <div className="team-scroll team-detail" data-state={task.status}>
        <p className="team-facts">
          {!(down && team.isGone(task.cellId)) && <span className="team-who"><Mark team={team} cellId={task.cellId} /><Name>{team.name(task.cellId)}</Name></span>}
          <State doing={doing} />
          <Age team={team} at={taskTime(task)} />
        </p>
        {down && <DownAgent team={team} agent={down} />}
        {!down && isOpen && team.needsRestart(task.cellId) && <DeafAgent team={team} cellId={task.cellId} />}
        {task.blockedReason && <p className="team-text" data-testid="team-reason">{taskReason(task.blockedReason, tr)}</p>}
        {isWaiting && !down && task.deliveryError && <p className="team-note">{tr('Agent jeszcze go nie dostał.')}</p>}
        {(agent || result) && (
          <div className="team-actions">
            {agent && <Button size="sm" testId="team-show-agent" onClick={() => focusCell(task.cellId)}>{tr('Pokaż agenta')}</Button>}
            {result && <Button size="sm" icon="copy" testId="team-copy-result" onClick={() => team.copy(resultText(result), 'Skopiowano wynik.')}>{tr('Kopiuj wynik')}</Button>}
          </div>
        )}
        {before.length > 0 && (
          <section>
            <h4>{tr('Czeka na')}</h4>
            {before.map(({ id, task: first }) => (first
              ? <Button key={id} variant="ghost" size="sm" className="team-before" testId={`team-before-${id}`} onClick={() => onOpen(id)}>{first.title}</Button>
              : <p key={id} className="team-note">{tr('Usunięto')}</p>))}
          </section>
        )}
        {result && (
          <section data-testid="team-result">
            <h4>{tr('Wynik zadania')}</h4>
            <p className="team-text">{result.summary}</p>
            {(result.branch || result.commit) && <p className="team-refs">{result.branch && <code>{result.branch}</code>}{result.commit && <code>{result.commit}</code>}</p>}
            {result.files.length > 0 && <ul className="team-files" aria-label={tr('Pliki')}>{result.files.map((file) => <li key={file}><code>{file}</code></li>)}</ul>}
            {result.tests.length > 0 && <><h4>{tr('Testy')}</h4><ul className="team-files">{result.tests.map((line) => <li key={line}>{line}</li>)}</ul></>}
          </section>
        )}
        <section>
          <h4>{tr('Treść zadania')}</h4>
          <p className="team-text">{task.prompt}</p>
          <p className="team-note">{team.name(task.fromCellId)}, {clock(task.createdAt, team.language)}</p>
        </section>
      </div>
    </Page>
  );
}
