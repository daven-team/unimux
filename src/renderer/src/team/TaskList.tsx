/** Rows of tasks, on the first page and on that of an agent. */
import { useState } from 'react';
import type { AgentTask } from '../../../shared/automation';
import { Button } from '../ui/Button';
import { Item } from '../ui/Item';
import { PanelList } from '../ui/Panel';
import { Age, doingOf, Name, State, taskTime } from './parts';
import type { Team } from './useTeam';

function TaskRow({ team, task, isOfOne = false, onOpen }: { team: Team; task: AgentTask; isOfOne?: boolean; onOpen(): void }) {
  return (
    <Item testId={`team-task-${task.id}`} className="team-row" data-state={task.status} data-stuck={team.stuck.get(task.id)?.kind} onClick={onOpen}
      title={<span title={task.title}>{task.title}</span>}
      meta={<Age team={team} at={taskTime(task)} />}
      description={<>{!isOfOne && !(team.isGone(task.cellId) && team.stuck.has(task.id)) && <Name>{team.name(task.cellId)}</Name>}<State doing={doingOf(task, team)} /></>} />
  );
}

export interface TaskRowsProps {
  team: Team;
  label: string;
  tasks: readonly AgentTask[];
  /** Of one agent, whose name stands above them. */
  isOfOne?: boolean;
  onOpen(taskId: string): void;
}

export function TaskRows({ team, label, tasks, isOfOne, onOpen }: TaskRowsProps) {
  return <PanelList ariaLabel={label} className="team-rows">{tasks.map((task) => <TaskRow key={task.id} team={team} task={task} isOfOne={isOfOne} onOpen={() => onOpen(task.id)} />)}</PanelList>;
}

/** The finished tasks, behind their number while there are open ones. */
export function DoneTasks({ team, tasks, isOpenFirst, onOpen }: Omit<TaskRowsProps, 'label' | 'isOfOne'> & { isOpenFirst: boolean }) {
  const { tr } = team;
  const [chosen, setChosen] = useState<boolean | null>(null);
  const isOpen = chosen ?? isOpenFirst;
  if (tasks.length === 0) return null;
  return (
    <div className="team-done">
      <Button variant="ghost" size="sm" icon={isOpen ? 'chevron-down' : 'chevron-right'} testId="team-done" aria-expanded={isOpen} onClick={() => setChosen(!isOpen)}>{`${tr('Zakończone')} ${tasks.length}`}</Button>
      {isOpen && <TaskRows team={team} label={tr('Zakończone')} tasks={tasks} onOpen={onOpen} />}
    </div>
  );
}
