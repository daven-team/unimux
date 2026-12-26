/** A new task for an agent: who, its name, what to do. Ctrl+Enter gives it. */
import { useState, type KeyboardEvent } from 'react';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Select } from '../ui/Select';
import { Textarea } from '../ui/Textarea';
import { Page } from './parts';
import type { Team } from './useTeam';

export function TaskForm({ team, onBack }: { team: Team; onBack(): void }) {
  const { tr, busy, paused, recipients } = team;
  const [chosen, setChosen] = useState('');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const target = recipients.some((agent) => agent.cell.id === chosen) ? chosen : recipients[0]?.cell.id;
  const canSend = !!target && !!title.trim() && !!prompt.trim() && !busy && !paused;
  const send = () => {
    if (canSend) void team.run('create_task', { cellId: target, title: title.trim(), prompt: prompt.trim() }).then((ok) => { if (ok) onBack(); });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || (!e.ctrlKey && !e.metaKey)) return;
    e.preventDefault();
    send();
  };
  return (
    <Page title={tr('Nowe zadanie')} testId="team-compose" onBack={onBack}>
      <form className="team-scroll team-form" onKeyDown={onKeyDown} onSubmit={(e) => { e.preventDefault(); send(); }}>
        <Select testId="team-compose-agent" aria-label={tr('Kto')} value={target ?? ''} disabled={busy} onChange={(e) => setChosen(e.target.value)}>
          {recipients.map(({ cell, grid, name }) => <option key={cell.id} value={cell.id}>{name} · {grid.name}</option>)}
        </Select>
        <Input testId="team-compose-title" autoFocus aria-label={tr('Tytuł zadania')} placeholder={tr('Tytuł zadania')} readOnly={busy} maxLength={140} value={title} onChange={setTitle} />
        <Textarea testId="team-compose-text" aria-label={tr('Treść zadania')} placeholder={tr('Treść zadania')} readOnly={busy} maxLength={32000} rows={6} autoGrow maxRows={16} value={prompt} onChange={setPrompt} />
        <Button variant="primary" type="submit" testId="team-compose-send" loading={busy} keepsFocus disabled={!busy && !canSend}>{tr('Przydziel zadanie')}</Button>
      </form>
    </Page>
  );
}
