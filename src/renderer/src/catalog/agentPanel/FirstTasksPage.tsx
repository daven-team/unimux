/** The first tasks an empty chat with the agent offers. Each field saves by itself; those of an agent of a project are read. */
import { useEffect, useRef, useState } from 'react';
import { MAX_STARTER, MAX_STARTERS } from '../../agent/agentFace';
import { useI18n } from '../../i18n';
import { useUnsavedEdits } from '../../shell/unsavedEdits';
import { Field } from '../../ui/Field';
import { Textarea } from '../../ui/Textarea';
import { changeAgent } from '../agentFile';
import { fieldKeys, type FilePageProps } from './fileParts';
import { PanelPage } from './PanelPage';

const linesOf = (starters: string): string[] => starters.split('\n').map((line) => line.trim()).filter(Boolean);
const PLACES = Array.from({ length: MAX_STARTERS }, (_, i) => i);

/** Puts one task in its place: an empty one goes, and the rest moves up. */
function withTask(starters: string, at: number, text: string): string {
  const lines = linesOf(starters);
  lines[Math.min(at, lines.length)] = text;
  return lines.filter(Boolean).join('\n');
}

export function FirstTasksPage({ agentRef, form, notice, isReadOnly, onBack }: Omit<FilePageProps, 'file' | 'entry'> & { isReadOnly: boolean }) {
  const { tr } = useI18n();
  const tasks = linesOf(form.starters);
  /** What is not in the file yet, by its place. */
  const [typed, setTyped] = useState<Readonly<Record<number, string>>>({});
  const now = useRef(typed);
  now.current = typed;
  useUnsavedEdits(Object.keys(typed).length > 0);

  /** Forgets what was typed; whether there was anything. `text`: only when it still says that. */
  function forget(at: number, text = now.current[at]): boolean {
    if (now.current[at] === undefined) return false;
    setTyped(({ [at]: last, ...others }) => (last === undefined || last === text ? others : { ...others, [at]: last }));
    return true;
  }

  async function save(at: number): Promise<void> {
    const text = now.current[at];
    if (text === undefined) return;
    const task = text.replace(/\s+/g, ' ').trim();
    // What was typed stays in the field when the file does not take it: the notice says why.
    if (task === (tasks[at] ?? '') || await changeAgent(agentRef, (file) => ({ ...file, starters: withTask(file.starters, at, task) }))) forget(at, text);
  }
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => () => { for (const at of PLACES) void latest.current(at); }, []);

  if (isReadOnly) {
    return (
      <PanelPage title={tr('Pierwsze zadania')} notice={notice} onBack={onBack}>
        <ol className="agent-panel__tasks">{tasks.map((task) => <li key={task}>{task}</li>)}</ol>
      </PanelPage>
    );
  }
  return (
    <PanelPage title={tr('Pierwsze zadania')} notice={notice} onBack={onBack}>
      {PLACES.map((at) => (
        <Field key={at} label={tr('Pierwsze zadanie {n}', { n: at + 1 })}>
          <Textarea
            value={typed[at] ?? tasks[at] ?? ''}
            rows={2}
            autoGrow
            maxRows={5}
            maxLength={MAX_STARTER}
            testId={`agent-panel-starter-${at + 1}`}
            onChange={(text) => setTyped((all) => ({ ...all, [at]: text }))}
            onBlur={() => void save(at)}
            onKeyDown={fieldKeys(() => void save(at), () => forget(at))}
          />
        </Field>
      ))}
      <p className="agent-panel__note">{tr('Pusty czat z tym agentem pokaże je do kliknięcia.')}</p>
    </PanelPage>
  );
}
