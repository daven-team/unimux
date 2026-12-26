/** The agents in the grids of the project, with what each of them does now. */
import { agentStuck } from '../../../shared/teamPanel';
import type { AgentRuntimeStatus } from '../../../shared/automation';
import { markOf, wordOf, type AppState } from '../../../shared/stateMarks';
import { useStore } from '../store';
import { CellCost } from '../usage/CellCost';
import { Item } from '../ui/Item';
import { PanelList } from '../ui/Panel';
import { DeafAgent, downWord, Mark, Page, State, type Doing } from './parts';
import type { Team, TeamAgent } from './useTeam';

/** What the state of its turn says where its cell waits for nothing. */
const TURN: Readonly<Record<AgentRuntimeStatus, AppState>> = { starting: 'working', working: 'working', ready: 'rest', needs_attention: 'question', unknown: 'rest', exited: 'rest' };

function AgentRow({ team, agent: { cell, grid, name }, onOpen }: { team: Team; agent: TeamAgent; onOpen(): void }) {
  const { tr } = team;
  const waits = useStore((st) => st.ui.waits[cell.id]);
  const status = team.runtime?.[cell.id] ?? 'unknown';
  const stuck = agentStuck(cell.id, team.tasks, team.stuck);
  const code = team.exits.get(cell.id)?.code ?? (stuck?.kind === 'ended' ? stuck.code : undefined);
  const hasEnded = stuck?.kind === 'ended' || status === 'exited' || team.exits.has(cell.id);
  let doing: Doing;
  if (stuck?.kind === 'never-started') doing = { word: downWord({ kind: 'never-started' }, tr), mark: 'error', isDown: true };
  // Only an exit code is an error: one that ended on /exit has the ring of its cell.
  else if (hasEnded) doing = code ? { word: downWord({ kind: 'ended', code }, tr), mark: 'error', isDown: true } : { word: tr('Agent zakończył działanie'), mark: 'exited' };
  else {
    const state = team.stoppedFor(cell.id) ?? TURN[status];
    const word = wordOf(state, { what: waits?.tool });
    doing = { word: word ? tr(word.key, word.params) : '', mark: markOf(state, 'cell') };
  }
  return (
    <Item testId={`team-agent-${cell.id}`} className="team-row" data-state={status} onClick={onOpen}
      media={<Mark team={team} cellId={cell.id} size={16} />} title={<span title={name}>{name}</span>} meta={<CellCost cell={cell} compact />}
      description={doing.word ? <State doing={doing} /> : <span className="team-name">{grid.name}</span>} />
  );
}

export function AgentsPage({ team, onBack, onOpen }: { team: Team; onBack(): void; onOpen(cellId: string): void }) {
  const { tr } = team;
  const deaf = team.agents.filter(({ cell }) => team.needsRestart(cell.id) && !agentStuck(cell.id, team.tasks, team.stuck));
  return (
    <Page title={tr('Agenci')} testId="team-agents" onBack={onBack}>
      <div className="team-scroll">
        {team.agents.length === 0 ? <p className="team-note">{tr('Brak agentów')}</p>
          : <PanelList ariaLabel={tr('Agenci')} className="team-rows">{team.agents.map((agent) => <AgentRow key={agent.cell.id} team={team} agent={agent} onOpen={() => onOpen(agent.cell.id)} />)}</PanelList>}
        {deaf.map(({ cell }) => <DeafAgent key={cell.id} team={team} cellId={cell.id} isNamed />)}
      </div>
    </Page>
  );
}
