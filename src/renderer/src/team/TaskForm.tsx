/** A new task for an agent: who, its name, what to do. Ctrl+Enter gives it. What is typed waits in the store. */
import type { KeyboardEvent } from 'react';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Select } from '../ui/Select';
import { Textarea } from '../ui/Textarea';
import { FIRST_FIELD, Page } from './parts';
import { changeTaskDraft, dropTaskDraft, NO_TASK, useTeamStore, type TaskDraft } from './teamStore';
import type { Team } from './useTeam';

export function TaskForm({ team, onBack }: { team: Team; onBack(): void }) {
  const { tr, busy, paused, recipients, project } = team;
  const draft = useTeamStore((st) => st.tasks[project.id] ?? NO_TASK);
  const { chosen, title, prompt } = draft;
  const change = (part: Partial<TaskDraft>) => changeTaskDraft(project.id, part);
  const target = recipients.some((agent) => agent.cell.id === chosen) ? chosen : recipients[0]?.cell.id;
  const canSend = !!target && !!title.trim() && !!prompt.trim() && !busy && !paused;
  const send = () => {
    if (!canSend) return;
    void team.run('create_task', { cellId: target, title: title.trim(), prompt: prompt.trim() }).then((ok) => {
      if (!ok) return;
      dropTaskDraft(project.id, draft);
      onBack();
    });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || (!e.ctrlKey && !e.metaKey)) return;
    e.preventDefault();
    send();
  };
  return (
    <Page title={tr('Nowe zadanie')} testId="team-compose" onBack={onBack}>
      <form className="team-scroll team-form" onKeyDown={onKeyDown} onSubmit={(e) => { e.preventDefault(); send(); }}>
        <Select testId="team-compose-agent" aria-label={tr('Kto')} value={target ?? ''} disabled={busy} onChange={(e) => change({ chosen: e.target.value })}>
          {recipients.map(({ cell, grid, name }) => <option key={cell.id} value={cell.id}>{name} · {grid.name}</option>)}
        </Select>
        <Input testId="team-compose-title" {...FIRST_FIELD} aria-label={tr('Tytuł zadania')} placeholder={tr('Tytuł zadania')} readOnly={busy} maxLength={140} value={title} onChange={(next) => change({ title: next })} />
        <Textarea testId="team-compose-text" aria-label={tr('Treść zadania')} placeholder={tr('Treść zadania')} readOnly={busy} maxLength={32000} rows={6} autoGrow maxRows={16} value={prompt} onChange={(next) => change({ prompt: next })} />
        <Button variant="primary" type="submit" testId="team-compose-send" loading={busy} keepsFocus disabled={!busy && !canSend}>{tr('Przydziel zadanie')}</Button>
      </form>
    </Page>
  );
}
